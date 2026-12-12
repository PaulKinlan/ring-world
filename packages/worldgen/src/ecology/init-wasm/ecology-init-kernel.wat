;; Hand-written zero-import WAT/WASM kernel for `createEcologyGrid` initialization (#5298).
;; Strictly <= 4,096 bytes with ZERO external WASM imports so `new WebAssembly.Module`
;; compiles synchronously on main threads, Web Workers, and Node with 0-ULP bit-exact parity.
;;
;; Memory layout (6 initial 64 KiB pages = 384 KiB, bounded max 8 pages = 512 KiB):
;;   0      ..   2047 : GX[256]          (f64)
;;   2048   ..   4095 : GY[256]          (f64)
;;   4096   ..   4127 : OCT_START[8]     (i32: [0..2]=builder h0, [3..4]=climate h0)
;;   4128   ..   4383 : SP_OPT_TEMP[32]  (f64)
;;   4384   ..   4639 : SP_TEMP_DENOM[32](f64)
;;   4640   ..   4895 : SP_OPT_WET_Q16[32](f64)
;;   4896   ..   4927 : SP_HAB_ID[32]    (u8: 0=land, 1=sea, 2=air)
;;   4928   ..   4959 : COL_HX0[8]       (i32)
;;   4960   ..   4991 : COL_HX1[8]       (i32)
;;   4992   ..   5055 : COL_TX[8]        (f64)
;;   5056   ..   5119 : COL_UX[8]        (f64)
;;   5120   ..   7167 : ROW_UNORM[256]   (f64)
;;   7168   ..   9215 : ROW_YB[256]      (f64)
;;   9216   ..  11263 : ROW_BANDS[256]   (f64)
;;   11264  ..  13311 : ROW_RIM_SCALE[256](f64)
;;   13312  ..  15359 : ROW_SNOW_COOL[256](f64)
;;   15360  ..  16383 : ROW_RAIN_R0[256] (i32: j0 * ns)
;;   16384  ..  18431 : ROW_RAIN_FY[256] (f64)
;;   18432  ..  23551 : ROW_Y0[1280]     (i32: [row * 5 + oct], max rows=256)
;;   23552  ..  28671 : ROW_Y1[1280]     (i32)
;;   28672  ..  38911 : ROW_TY[1280]     (f64)
;;   38912  ..  49151 : ROW_VY[1280]     (f64)
;;   49152  .. 151551 : MEM_RAIN[25600]  (f32: ns * nu <= 25,600)
;;   151552 .. 153599 : CHUNK_GLASS[2048](u8)
;;   153600 .. 169983 : CHUNK_HEIGHT[2048](f64)
;;   169984 .. 186367 : CHUNK_TEMP[2048] (f64)
;;   186368 .. 202751 : CHUNK_RAIN_BASE[2048](f64)
;;   202752 .. 219135 : CHUNK_EXP_ARG[2048](f64)
;;   219136 .. 223231 : OUT_BASE_TEMP[2048](i16)
;;   223232 .. 227327 : OUT_BASE_WET[2048](u16)
;;   227328 .. 231423 : OUT_LAND_MASK[2048](u16)
;;   231424 .. 362495 : OUT_SUITABILITY[65536](u16: 2048 * 32)
(module
  (memory (export "mem") 6 8)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.lt (local.get $x) (local.get $lo))
      (then (local.get $lo))
      (else
        (if (result f64) (f64.gt (local.get $x) (local.get $hi))
          (then (local.get $hi))
          (else (local.get $x))
        )
      )
    )
  )

  ;; Exact IEEE-754 match to JS `Math.round(x)` for bounded values in [-1e12, 1e12].
  (func $roundJs (param $x f64) (result f64)
    (local $fl f64)
    (local.set $fl (f64.floor (local.get $x)))
    (if (result f64) (f64.ge (f64.sub (local.get $x) (local.get $fl)) (f64.const 0.5))
      (then (f64.add (local.get $fl) (f64.const 1.0)))
      (else (local.get $fl))
    )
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

  (func $wrap (param $x f64) (param $period i32) (result f64)
    (local $pf f64)
    (local $r f64)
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

  ;; Precomputes column X hash lanes and fade weights into COL_*[slot].
  (func $prepColOct (param $slot i32) (param $x f64) (param $px i32)
    (local $fx f64)
    (local $x0 i32)
    (local $x1 i32)
    (local $tx f64)
    (local $h0 i32)
    (local $s4 i32)
    (local $s8 i32)
    (local.set $fx (f64.floor (local.get $x)))
    (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
    (local.set $x0 (i32.trunc_f64_s (local.get $fx)))
    (local.set $x1 (i32.add (local.get $x0) (i32.const 1)))
    (if (i32.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (i32.const 0))))
    (local.set $s4 (i32.shl (local.get $slot) (i32.const 2)))
    (local.set $s8 (i32.shl (local.get $slot) (i32.const 3)))
    (local.set $h0 (i32.load offset=4096 (local.get $s4)))
    (i32.store offset=4928 (local.get $s4) (call $hashLane (local.get $h0) (local.get $x0)))
    (i32.store offset=4960 (local.get $s4) (call $hashLane (local.get $h0) (local.get $x1)))
    (f64.store offset=4992 (local.get $s8) (local.get $tx))
    (f64.store offset=5056 (local.get $s8) (call $fade (local.get $tx)))
  )

  ;; Samples one separable gradient octave from cached COL_*[colOct] and ROW_*[rowSlot].
  (func $sampleSepOct (param $colOct i32) (param $rowSlot i32) (result f64)
    (local $c4 i32)
    (local $c8 i32)
    (local $r4 i32)
    (local $r8 i32)
    (local $hx0 i32)
    (local $hx1 i32)
    (local $tx f64)
    (local $u f64)
    (local $y0 i32)
    (local $y1 i32)
    (local $ty f64)
    (local $v f64)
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

    (local.set $c4 (i32.shl (local.get $colOct) (i32.const 2)))
    (local.set $c8 (i32.shl (local.get $colOct) (i32.const 3)))
    (local.set $r4 (i32.shl (local.get $rowSlot) (i32.const 2)))
    (local.set $r8 (i32.shl (local.get $rowSlot) (i32.const 3)))

    (local.set $hx0 (i32.load offset=4928 (local.get $c4)))
    (local.set $hx1 (i32.load offset=4960 (local.get $c4)))
    (local.set $tx (f64.load offset=4992 (local.get $c8)))
    (local.set $u (f64.load offset=5056 (local.get $c8)))

    (local.set $y0 (i32.load offset=18432 (local.get $r4)))
    (local.set $y1 (i32.load offset=23552 (local.get $r4)))
    (local.set $ty (f64.load offset=28672 (local.get $r8)))
    (local.set $v (f64.load offset=38912 (local.get $r8)))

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

  (func $storeRowY (param $idx i32) (param $y f64)
    (local $fy f64)
    (local $ty f64)
    (local $y0 i32)
    (local $i4 i32)
    (local $i8 i32)
    (local.set $fy (f64.floor (local.get $y)))
    (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
    (local.set $y0 (i32.trunc_f64_s (local.get $fy)))
    (local.set $i4 (i32.shl (local.get $idx) (i32.const 2)))
    (local.set $i8 (i32.shl (local.get $idx) (i32.const 3)))
    (i32.store offset=18432 (local.get $i4) (local.get $y0))
    (i32.store offset=23552 (local.get $i4) (i32.add (local.get $y0) (i32.const 1)))
    (f64.store offset=28672 (local.get $i8) (local.get $ty))
    (f64.store offset=38912 (local.get $i8) (call $fade (local.get $ty)))
  )

  ;; Precomputes row-invariant rain bilinear indices and 5-octave Y lattice terms once per grid.
  (func (export "prepareRows")
    (param $rows i32)
    (param $ns i32)
    (param $nu i32)
    (local $row i32)
    (local $r4 i32)
    (local $r8 i32)
    (local $u f64)
    (local $y f64)
    (local $j0 i32)
    (local $yb f64)
    (local $yc f64)
    (local $base5 i32)

    (local.set $row (i32.const 0))
    (block $done
      (loop $rowLoop
        (br_if $done (i32.ge_s (local.get $row) (local.get $rows)))
        (local.set $r4 (i32.shl (local.get $row) (i32.const 2)))
        (local.set $r8 (i32.shl (local.get $row) (i32.const 3)))
        (local.set $u (f64.load offset=5120 (local.get $r8)))

        ;; Rain bilinear row coordinates matching climate.ts:readGrid(rain, s, u).
        (local.set $y
          (f64.mul
            (f64.mul (f64.add (local.get $u) (f64.const 1.0)) (f64.const 0.5))
            (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 1)))
          )
        )
        (local.set $j0
          (i32.trunc_f64_s
            (f64.min
              (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 2)))
              (f64.floor (local.get $y))
            )
          )
        )
        (if (i32.lt_s (local.get $j0) (i32.const 0)) (then (local.set $j0 (i32.const 0))))
        (i32.store offset=15360 (local.get $r4) (i32.mul (local.get $j0) (local.get $ns)))
        (f64.store offset=16384 (local.get $r8) (f64.sub (local.get $y) (f64.convert_i32_s (local.get $j0))))

        ;; Builder 3 octaves (slots 0..2) and climate 2 octaves (slots 3..4).
        (local.set $base5 (i32.mul (local.get $row) (i32.const 5)))
        (local.set $yb (f64.load offset=7168 (local.get $r8)))
        (call $storeRowY (local.get $base5) (local.get $yb))
        (call $storeRowY (i32.add (local.get $base5) (i32.const 1)) (f64.mul (local.get $yb) (f64.const 2.0)))
        (call $storeRowY (i32.add (local.get $base5) (i32.const 2)) (f64.mul (local.get $yb) (f64.const 4.0)))

        (local.set $yc (f64.mul (local.get $u) (f64.const 2.0)))
        (call $storeRowY (i32.add (local.get $base5) (i32.const 3)) (local.get $yc))
        (call $storeRowY (i32.add (local.get $base5) (i32.const 4)) (f64.mul (local.get $yc) (f64.const 2.0)))

        (local.set $row (i32.add (local.get $row) (i32.const 1)))
        (br $rowLoop)
      )
    )
  )

  ;; Phase 1: Evaluates coarse height (if useRingV1 != 0), 2-octave climate fbm2, tempC,
  ;; bilinear rainBase, and dexp argument into CHUNK_*[0 .. colCount * rows - 1].
  (func (export "prepInitChunk")
    (param $startCol i32)
    (param $colCount i32)
    (param $totalCols i32)
    (param $rows i32)
    (param $ns i32)
    (param $builderPeriodS i32)
    (param $builderSeaOffset f64)
    (param $firstPeriodX i32)
    (param $seaLevelTempC f64)
    (param $waterLevelM f64)
    (param $useRingV1 i32)

    (local $lc i32)
    (local $row i32)
    (local $cell i32)
    (local $c8 i32)
    (local $r4 i32)
    (local $r8 i32)
    (local $totalColsF f64)
    (local $nsF64 f64)
    (local $sNorm f64)
    (local $xb f64)
    (local $xc f64)
    (local $px i32)
    (local $rx f64)
    (local $rFloor f64)
    (local $ia i32)
    (local $ib i32)
    (local $fx f64)
    (local $invFx f64)
    (local $base5 i32)
    (local $sum f64)
    (local $nVal f64)
    (local $raw f64)
    (local $h f64)
    (local $rimScale f64)
    (local $nClim f64)
    (local $r0 i32)
    (local $r1 i32)
    (local $fy f64)
    (local $top f64)
    (local $bot f64)
    (local $g00 f64)
    (local $g10 f64)
    (local $g01 f64)
    (local $g11 f64)
    (local $above f64)
    (local $tempC f64)
    (local $warm f64)

    (local.set $totalColsF (f64.convert_i32_s (local.get $totalCols)))
    (local.set $nsF64 (f64.convert_i32_s (local.get $ns)))
    (local.set $cell (i32.const 0))
    (local.set $lc (i32.const 0))

    (block $colDone
      (loop $colLoop
        (br_if $colDone (i32.ge_s (local.get $lc) (local.get $colCount)))
        (local.set $sNorm
          (f64.div
            (f64.add (f64.convert_i32_s (i32.add (local.get $startCol) (local.get $lc))) (f64.const 0.5))
            (local.get $totalColsF)
          )
        )

        ;; Builder column prep (only when ring-v1 base heights are evaluated in WASM).
        (if (local.get $useRingV1)
          (then
            (local.set $px (local.get $builderPeriodS))
            (local.set $xb (call $wrap (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $px))) (local.get $px)))
            (call $prepColOct (i32.const 0) (local.get $xb) (local.get $px))
            (local.set $xb (f64.mul (local.get $xb) (f64.const 2.0)))
            (local.set $px (i32.shl (local.get $px) (i32.const 1)))
            (call $prepColOct (i32.const 1) (local.get $xb) (local.get $px))
            (local.set $xb (f64.mul (local.get $xb) (f64.const 2.0)))
            (local.set $px (i32.shl (local.get $px) (i32.const 1)))
            (call $prepColOct (i32.const 2) (local.get $xb) (local.get $px))
          )
        )

        ;; Climate 2-octave column prep.
        (local.set $px (local.get $firstPeriodX))
        (local.set $xc (call $wrap (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $px))) (local.get $px)))
        (call $prepColOct (i32.const 3) (local.get $xc) (local.get $px))
        (call $prepColOct (i32.const 4) (f64.mul (local.get $xc) (f64.const 2.0)) (i32.shl (local.get $px) (i32.const 1)))

        ;; Rain bilinear column indices (wrapping modulo ns).
        (local.set $rx (f64.mul (local.get $sNorm) (local.get $nsF64)))
        (local.set $rFloor (f64.floor (local.get $rx)))
        (local.set $fx (f64.sub (local.get $rx) (local.get $rFloor)))
        (local.set $invFx (f64.sub (f64.const 1.0) (local.get $fx)))
        (local.set $ia (i32.rem_s (i32.trunc_f64_s (local.get $rFloor)) (local.get $ns)))
        (if (i32.lt_s (local.get $ia) (i32.const 0))
          (then (local.set $ia (i32.add (local.get $ia) (local.get $ns))))
        )
        (local.set $ib (i32.add (local.get $ia) (i32.const 1)))
        (if (i32.eq (local.get $ib) (local.get $ns)) (then (local.set $ib (i32.const 0))))

        (local.set $row (i32.const 0))
        (block $rowDone
          (loop $rowLoop
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rows)))
            (local.set $c8 (i32.shl (local.get $cell) (i32.const 3)))
            (local.set $r4 (i32.shl (local.get $row) (i32.const 2)))
            (local.set $r8 (i32.shl (local.get $row) (i32.const 3)))
            (local.set $base5 (i32.mul (local.get $row) (i32.const 5)))

            (if (local.get $useRingV1)
              (then
                (local.set $sum (f64.const 0.0))
                (local.set $sum
                  (f64.add (local.get $sum) (call $sampleSepOct (i32.const 0) (local.get $base5)))
                )
                (local.set $sum
                  (f64.add
                    (local.get $sum)
                    (f64.mul (f64.const 0.5) (call $sampleSepOct (i32.const 1) (i32.add (local.get $base5) (i32.const 1))))
                  )
                )
                (local.set $sum
                  (f64.add
                    (local.get $sum)
                    (f64.mul (f64.const 0.25) (call $sampleSepOct (i32.const 2) (i32.add (local.get $base5) (i32.const 2))))
                  )
                )
                (local.set $nVal (call $clamp (f64.div (local.get $sum) (f64.const 1.75)) (f64.const -1.0) (f64.const 1.0)))
                (local.set $raw (f64.add (local.get $nVal) (f64.load offset=9216 (local.get $r8))))
                (local.set $h
                  (f64.mul (f64.sub (local.get $raw) (local.get $builderSeaOffset)) (f64.const 900.0))
                )
                (local.set $rimScale (f64.load offset=11264 (local.get $r8)))
                (if (f64.ne (local.get $rimScale) (f64.const 0.0))
                  (then
                    (local.set $h
                      (f64.add
                        (local.get $h)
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
                )
                (f64.store offset=153600 (local.get $c8) (local.get $h))
              )
              (else
                (local.set $h (f64.load offset=153600 (local.get $c8)))
              )
            )

            ;; Climate 2-octave province noise: matching fbm2 sum = (n0 + 0.5 * n1) / 1.5.
            (local.set $sum (call $sampleSepOct (i32.const 3) (i32.add (local.get $base5) (i32.const 3))))
            (local.set $sum
              (f64.add
                (local.get $sum)
                (f64.mul (f64.const 0.5) (call $sampleSepOct (i32.const 4) (i32.add (local.get $base5) (i32.const 4))))
              )
            )
            (local.set $nClim (call $clamp (f64.div (local.get $sum) (f64.const 1.5)) (f64.const -1.0) (f64.const 1.0)))

            ;; Rain grid bilinear sample at (ia/ib, r0/r1).
            (local.set $r0 (i32.load offset=15360 (local.get $r4)))
            (local.set $r1 (i32.add (local.get $r0) (local.get $ns)))
            (local.set $fy (f64.load offset=16384 (local.get $r8)))
            (local.set $g00 (f64.promote_f32 (f32.load offset=49152 (i32.shl (i32.add (local.get $r0) (local.get $ia)) (i32.const 2)))))
            (local.set $g10 (f64.promote_f32 (f32.load offset=49152 (i32.shl (i32.add (local.get $r0) (local.get $ib)) (i32.const 2)))))
            (local.set $g01 (f64.promote_f32 (f32.load offset=49152 (i32.shl (i32.add (local.get $r1) (local.get $ia)) (i32.const 2)))))
            (local.set $g11 (f64.promote_f32 (f32.load offset=49152 (i32.shl (i32.add (local.get $r1) (local.get $ib)) (i32.const 2)))))
            (local.set $top (f64.add (f64.mul (local.get $g00) (local.get $invFx)) (f64.mul (local.get $g10) (local.get $fx))))
            (local.set $bot (f64.add (f64.mul (local.get $g01) (local.get $invFx)) (f64.mul (local.get $g11) (local.get $fx))))
            (f64.store
              offset=186368
              (local.get $c8)
              (f64.add (f64.mul (local.get $top) (f64.sub (f64.const 1.0) (local.get $fy))) (f64.mul (local.get $bot) (local.get $fy)))
            )

            ;; tempC = seaLevelTempC - 0.0065 * above - ROW_SNOW_COOL + 1.5 * nClim
            (local.set $above
              (if (result f64) (f64.gt (local.get $h) (local.get $waterLevelM))
                (then (f64.sub (local.get $h) (local.get $waterLevelM)))
                (else (f64.const 0.0))
              )
            )
            (local.set $tempC
              (f64.add
                (f64.sub
                  (f64.sub (local.get $seaLevelTempC) (f64.mul (f64.const 0.0065) (local.get $above)))
                  (f64.load offset=13312 (local.get $r8))
                )
                (f64.mul (f64.const 1.5) (local.get $nClim))
              )
            )
            (f64.store offset=169984 (local.get $c8) (local.get $tempC))

            (local.set $warm
              (call $clamp
                (f64.mul (f64.const 0.06) (f64.sub (local.get $tempC) (f64.const 14.0)))
                (f64.const -1.6)
                (f64.const 0.9)
              )
            )
            (f64.store
              offset=202752
              (local.get $c8)
              (f64.add (f64.mul (f64.const 1.1) (local.get $nClim)) (local.get $warm))
            )

            (local.set $cell (i32.add (local.get $cell) (i32.const 1)))
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLoop)
          )
        )
        (local.set $lc (i32.add (local.get $lc) (i32.const 1)))
        (br $colLoop)
      )
    )
  )

  ;; Phase 2: Computes rainMm, wetness, landMaskQ16, baseTempC, baseWetnessQ16, and suitabilityQ16
  ;; for CHUNK_*[0 .. colCount * rows - 1] after JS updates CHUNK_EXP_ARG with `dexp`.
  (func (export "finishInitChunk")
    (param $colCount i32)
    (param $rows i32)
    (param $spCount i32)
    (param $waterLevelM f64)
    (param $prodScale f64)

    (local $lc i32)
    (local $inGlass i32)
    (local $row i32)
    (local $cell i32)
    (local $c2 i32)
    (local $c8 i32)
    (local $rawH f64)
    (local $tLand f64)
    (local $landFrac f64)
    (local $landQ16 i32)
    (local $landF f64)
    (local $tempRaw f64)
    (local $tempC f64)
    (local $rainMm f64)
    (local $demand f64)
    (local $wetRaw f64)
    (local $wetQ16 i32)
    (local $wetQF f64)
    (local $sp i32)
    (local $sp8 i32)
    (local $dst i32)
    (local $habId i32)
    (local $dt f64)
    (local $tempFit f64)
    (local $wetDiff f64)
    (local $wetFit f64)
    (local $habFit f64)
    (local $suitF f64)

    (local.set $cell (i32.const 0))
    (local.set $dst (i32.const 0))
    (local.set $lc (i32.const 0))

    (block $colDone
      (loop $colLoop
        (br_if $colDone (i32.ge_s (local.get $lc) (local.get $colCount)))
        (local.set $inGlass (i32.load8_u offset=151552 (local.get $lc)))
        (local.set $row (i32.const 0))

        (block $rowDone
          (loop $rowLoop
            (br_if $rowDone (i32.ge_s (local.get $row) (local.get $rows)))
            (local.set $c2 (i32.shl (local.get $cell) (i32.const 1)))
            (local.set $c8 (i32.shl (local.get $cell) (i32.const 3)))

            ;; landQ16 = inGlass ? 0 : roundClampU16(smoothstep(-40, 40, safeH - waterLevelM) * 65535)
            (if (local.get $inGlass)
              (then (local.set $landQ16 (i32.const 0)))
              (else
                (local.set $rawH (f64.load offset=153600 (local.get $c8)))
                (if (f64.ne (f64.sub (local.get $rawH) (local.get $rawH)) (f64.const 0.0))
                  (then (local.set $rawH (f64.const 0.0)))
                )
                (local.set $tLand
                  (call $clamp
                    (f64.div
                      (f64.sub (f64.sub (local.get $rawH) (local.get $waterLevelM)) (f64.const -40.0))
                      (f64.const 80.0)
                    )
                    (f64.const 0.0)
                    (f64.const 1.0)
                  )
                )
                (local.set $landFrac
                  (f64.mul
                    (f64.mul (local.get $tLand) (local.get $tLand))
                    (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tLand)))
                  )
                )
                (local.set $landQ16
                  (i32.trunc_f64_s
                    (call $clamp
                      (call $roundJs (f64.mul (local.get $landFrac) (f64.const 65535.0)))
                      (f64.const 0.0)
                      (f64.const 65535.0)
                    )
                  )
                )
              )
            )
            (i32.store16 offset=227328 (local.get $c2) (local.get $landQ16))

            (local.set $tempRaw (f64.load offset=169984 (local.get $c8)))
            (if (f64.eq (f64.sub (local.get $tempRaw) (local.get $tempRaw)) (f64.const 0.0))
              (then (local.set $tempC (call $clamp (local.get $tempRaw) (f64.const -100.0) (f64.const 100.0))))
              (else (local.set $tempC (f64.const 15.0)))
            )
            (i32.store16 offset=219136 (local.get $c2) (i32.trunc_f64_s (call $roundJs (f64.mul (local.get $tempC) (f64.const 10.0)))))

            (local.set $rainMm
              (call $clamp
                (f64.mul
                  (f64.mul (f64.const 1100.0) (f64.load offset=186368 (local.get $c8)))
                  (f64.load offset=202752 (local.get $c8))
                )
                (f64.const 15.0)
                (f64.const 6000.0)
              )
            )
            (local.set $demand
              (f64.add (f64.const 350.0) (f64.mul (f64.const 45.0) (f64.max (local.get $tempRaw) (f64.const 0.0))))
            )
            (local.set $wetRaw (f64.div (local.get $rainMm) (f64.add (local.get $rainMm) (local.get $demand))))
            (if (f64.ne (f64.sub (local.get $wetRaw) (local.get $wetRaw)) (f64.const 0.0))
              (then (local.set $wetRaw (f64.const 0.5)))
            )
            (local.set $wetQ16
              (i32.trunc_f64_s
                (call $clamp
                  (call $roundJs (f64.mul (call $clamp (local.get $wetRaw) (f64.const 0.0) (f64.const 1.0)) (f64.const 65535.0)))
                  (f64.const 0.0)
                  (f64.const 65535.0)
                )
              )
            )
            (i32.store16 offset=223232 (local.get $c2) (local.get $wetQ16))

            (local.set $wetQF (f64.convert_i32_s (local.get $wetQ16)))
            (local.set $landF (f64.div (f64.convert_i32_s (local.get $landQ16)) (f64.const 65535.0)))

            (local.set $sp (i32.const 0))
            (block $spDone
              (loop $spLoop
                (br_if $spDone (i32.ge_s (local.get $sp) (local.get $spCount)))
                (local.set $habId (i32.load8_u offset=4896 (local.get $sp)))
                (if (i32.and (local.get $inGlass) (i32.ne (local.get $habId) (i32.const 2)))
                  (then
                    (i32.store16 offset=231424 (i32.shl (local.get $dst) (i32.const 1)) (i32.const 0))
                  )
                  (else
                    (local.set $sp8 (i32.shl (local.get $sp) (i32.const 3)))
                    (local.set $dt (f64.abs (f64.sub (local.get $tempC) (f64.load offset=4128 (local.get $sp8)))))
                    (local.set $tempFit
                      (call $clamp
                        (f64.sub (f64.const 1.0) (f64.div (local.get $dt) (f64.load offset=4384 (local.get $sp8))))
                        (f64.const 0.05)
                        (f64.const 1.0)
                      )
                    )
                    (local.set $wetDiff
                      (f64.div
                        (f64.abs (f64.sub (local.get $wetQF) (f64.load offset=4640 (local.get $sp8))))
                        (f64.const 65536.0)
                      )
                    )
                    (local.set $wetFit
                      (call $clamp
                        (f64.sub (f64.const 1.0) (f64.mul (local.get $wetDiff) (f64.const 0.9)))
                        (f64.const 0.15)
                        (f64.const 1.0)
                      )
                    )
                    (local.set $habFit
                      (if (result f64) (i32.eq (local.get $habId) (i32.const 1))
                        (then (f64.sub (f64.const 1.0) (local.get $landF)))
                        (else
                          (if (result f64) (i32.eq (local.get $habId) (i32.const 2))
                            (then (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $landF))))
                            (else (local.get $landF))
                          )
                        )
                      )
                    )
                    (local.set $suitF
                      (call $clamp
                        (call $roundJs
                          (f64.mul
                            (f64.mul (f64.mul (local.get $tempFit) (local.get $wetFit)) (local.get $habFit))
                            (f64.const 65535.0)
                          )
                        )
                        (f64.const 0.0)
                        (f64.const 65535.0)
                      )
                    )
                    (if (f64.ne (local.get $prodScale) (f64.const 1.0))
                      (then
                        (local.set $suitF
                          (call $clamp
                            (call $roundJs (f64.mul (local.get $suitF) (local.get $prodScale)))
                            (f64.const 0.0)
                            (f64.const 65535.0)
                          )
                        )
                      )
                    )
                    (i32.store16 offset=231424 (i32.shl (local.get $dst) (i32.const 1)) (i32.trunc_f64_s (local.get $suitF)))
                  )
                )
                (local.set $dst (i32.add (local.get $dst) (i32.const 1)))
                (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                (br $spLoop)
              )
            )

            (local.set $cell (i32.add (local.get $cell) (i32.const 1)))
            (local.set $row (i32.add (local.get $row) (i32.const 1)))
            (br $rowLoop)
          )
        )
        (local.set $lc (i32.add (local.get $lc) (i32.const 1)))
        (br $colLoop)
      )
    )
  )
)

(module
  ;; Synchronous <= 4,096 B zero-import Fixed-Width 128-bit SIMD WAT/WASM kernel for
  ;; worldgen sampleWeatherBand(width, height) (#1388, #6694).
  ;; Uses 16B interleaved (gx, gy) gradient pairs + i32x4 row hashing + f64x2 fused 2-octave
  ;; synoptic fbm2 + ring-invariant baseWet + cloud/precip quantize with exact 0-ULP parity.
  ;; Zero Relaxed SIMD opcodes; bounded linear memory (3 initial = 192 KiB, 128 max = 8 MiB).
  ;;
  ;; Fixed 16B-aligned memory map (0 .. 56,639):
  ;;       0 ..  4,095 : GXY[256] (f64x2 interleaved [gx, gy])
  ;;   4,096 ..  5,119 : HX0[256] (i32)
  ;;   5,120 ..  7,167 : HX1[512] (i32)
  ;;   7,168 .. 23,679 : Oct0 row buffers (4 * 258 f64x2 = 16,512 B; 4,128 B each):
  ;;                     TOP0@7168, BOT0@11296, SC_TOP0@15424, SC_BOT0@19552
  ;;  23,680 .. 56,575 : Oct1 row buffers (4 * 514 f64x2 = 32,896 B; 8,224 B each):
  ;;                     TOP1@23680, BOT1@31904, SC_TOP1@40128, SC_BOT1@48352
  ;;  56,576 .. 56,639 : Row state slots (slot0@56576: [prevY0, top0, bot0];
  ;;                     slot1@56592: [prevY1, top1, bot1]; padded to 64 B).
  ;;  56,640+          : Dynamic per-band buffers allocated by runtime.ts.
  (memory (export "mem") 3 128)

  (func $hashLane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379)))
        (i32.const 17)
      )
      (i32.const 668265263)
    )
  )

  (func $fade2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul
          (local.get $t)
          (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0)))
        )
        (f64x2.splat (f64.const 10.0))
      )
    )
  )

  (func $fillHxRange (param $seed i32) (param $dstPtr i32) (param $n i32)
    (local $c i32)
    (local.set $c (i32.const 0))
    (block $d
      (loop $l
        (br_if $d (i32.ge_s (local.get $c) (local.get $n)))
        (i32.store
          (i32.add (local.get $dstPtr) (i32.shl (local.get $c) (i32.const 2)))
          (call $hashLane (local.get $seed) (local.get $c))
        )
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $l)
      )
    )
  )

  ;; Precomputes HX0[0..px0-1] and HX1[0..2*px0-1] for the active ring's synoptic octave seeds.
  (func (export "initHx")
    (param $synOct0 i32)
    (param $synOct1 i32)
    (param $px0 i32)
    (call $fillHxRange (local.get $synOct0) (i32.const 4096) (local.get $px0))
    (call $fillHxRange (local.get $synOct1) (i32.const 5120) (i32.shl (local.get $px0) (i32.const 1)))
  )

  ;; Fills interleaved outGxy[0..period] (with wrap ghost at [period]) using i32x4 + v128 loads.
  (func $fillRowGxy
    (param $hxPtr i32)
    (param $period i32)
    (param $rowY i32)
    (param $outGxyPtr i32)
    (local $c i32)
    (local $lim4 i32)
    (local $a i32)
    (local $dst i32)
    (local $vYP3 v128)
    (local $vP2 v128)
    (local $vP3 v128)
    (local $vP4 v128)
    (local $vH v128)

    (local.set $vYP3 (i32x4.splat (i32.mul (local.get $rowY) (i32.const -1028477379))))
    (local.set $vP2 (i32x4.splat (i32.const -2048144777)))
    (local.set $vP3 (i32x4.splat (i32.const -1028477379)))
    (local.set $vP4 (i32x4.splat (i32.const 668265263)))
    (local.set $lim4 (i32.and (local.get $period) (i32.const -4)))
    (local.set $c (i32.const 0))

    (block $d4
      (loop $l4
        (br_if $d4 (i32.ge_s (local.get $c) (local.get $lim4)))
        (local.set $vH
          (i32x4.add
            (v128.load (i32.add (local.get $hxPtr) (i32.shl (local.get $c) (i32.const 2))))
            (local.get $vYP3)
          )
        )
        (local.set $vH
          (i32x4.mul
            (v128.or
              (i32x4.shl (local.get $vH) (i32.const 17))
              (i32x4.shr_u (local.get $vH) (i32.const 15))
            )
            (local.get $vP4)
          )
        )
        (local.set $vH (v128.xor (local.get $vH) (i32x4.shr_u (local.get $vH) (i32.const 15))))
        (local.set $vH (i32x4.mul (local.get $vH) (local.get $vP2)))
        (local.set $vH (v128.xor (local.get $vH) (i32x4.shr_u (local.get $vH) (i32.const 13))))
        (local.set $vH (i32x4.mul (local.get $vH) (local.get $vP3)))
        (local.set $vH (v128.xor (local.get $vH) (i32x4.shr_u (local.get $vH) (i32.const 16))))
        (local.set $vH (i32x4.shl (i32x4.shr_u (local.get $vH) (i32.const 24)) (i32.const 4)))

        (local.set $dst (i32.add (local.get $outGxyPtr) (i32.shl (local.get $c) (i32.const 4))))
        (v128.store (local.get $dst) (v128.load (i32x4.extract_lane 0 (local.get $vH))))
        (v128.store offset=16 (local.get $dst) (v128.load (i32x4.extract_lane 1 (local.get $vH))))
        (v128.store offset=32 (local.get $dst) (v128.load (i32x4.extract_lane 2 (local.get $vH))))
        (v128.store offset=48 (local.get $dst) (v128.load (i32x4.extract_lane 3 (local.get $vH))))

        (local.set $c (i32.add (local.get $c) (i32.const 4)))
        (br $l4)
      )
    )

    (block $dt
      (loop $lt
        (br_if $dt (i32.ge_s (local.get $c) (local.get $period)))
        (local.set $a
          (call $hashLane
            (i32.load (i32.add (local.get $hxPtr) (i32.shl (local.get $c) (i32.const 2))))
            (local.get $rowY)
          )
        )
        (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 15))))
        (local.set $a (i32.mul (local.get $a) (i32.const -2048144777)))
        (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 13))))
        (local.set $a (i32.mul (local.get $a) (i32.const -1028477379)))
        (local.set $a (i32.shl (i32.shr_u (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 16))) (i32.const 24)) (i32.const 4)))
        (v128.store (i32.add (local.get $outGxyPtr) (i32.shl (local.get $c) (i32.const 4))) (v128.load (local.get $a)))
        (local.set $c (i32.add (local.get $c) (i32.const 1)))
        (br $lt)
      )
    )

    ;; Mirror wrap ghost slot at [period] so x1 is always c + 1.
    (v128.store
      (i32.add (local.get $outGxyPtr) (i32.shl (local.get $period) (i32.const 4)))
      (v128.load (local.get $outGxyPtr))
    )
  )

  ;; Scales [gx, gy] -> [gx, gy * factor] for [0..period] in one 16B f64x2.mul per corner.
  (func $scaleRowGxy
    (param $inPtr i32)
    (param $period i32)
    (param $factor f64)
    (param $outPtr i32)
    (local $off i32)
    (local $end i32)
    (local $vFac v128)
    (local.set $vFac (f64x2.replace_lane 1 (v128.const f64x2 1.0 1.0) (local.get $factor)))
    (local.set $end (i32.shl (i32.add (local.get $period) (i32.const 1)) (i32.const 4)))
    (local.set $off (i32.const 0))
    (block $d
      (loop $l
        (br_if $d (i32.ge_s (local.get $off) (local.get $end)))
        (v128.store
          (i32.add (local.get $outPtr) (local.get $off))
          (f64x2.mul (v128.load (i32.add (local.get $inPtr) (local.get $off))) (local.get $vFac))
        )
        (local.set $off (i32.add (local.get $off) (i32.const 16)))
        (br $l)
      )
    )
  )

  ;; Updates double-buffered interleaved row gradients for one octave slot and returns fade(ty).
  (func $prepOctRow
    (param $slotPtr i32)
    (param $hxPtr i32)
    (param $period i32)
    (param $yy f64)
    (param $scTopPtr i32)
    (param $scBotPtr i32)
    (result f64)
    (local $fy f64)
    (local $yi i32)
    (local $ty f64)
    (local $prevY i32)
    (local $topPtr i32)
    (local $botPtr i32)
    (local $tmp i32)

    (local.set $fy (f64.floor (local.get $yy)))
    (local.set $yi (i32.trunc_f64_s (local.get $fy)))
    (local.set $ty (f64.sub (local.get $yy) (local.get $fy)))
    (local.set $prevY (i32.load (local.get $slotPtr)))
    (local.set $topPtr (i32.load offset=4 (local.get $slotPtr)))
    (local.set $botPtr (i32.load offset=8 (local.get $slotPtr)))

    (if (i32.ne (local.get $yi) (local.get $prevY))
      (then
        (if (i32.eq (local.get $yi) (i32.add (local.get $prevY) (i32.const 1)))
          (then
            (local.set $tmp (local.get $topPtr))
            (local.set $topPtr (local.get $botPtr))
            (local.set $botPtr (local.get $tmp))
            (i32.store offset=4 (local.get $slotPtr) (local.get $topPtr))
            (i32.store offset=8 (local.get $slotPtr) (local.get $botPtr))
            (call $fillRowGxy (local.get $hxPtr) (local.get $period) (i32.add (local.get $yi) (i32.const 1)) (local.get $botPtr))
          )
          (else
            (call $fillRowGxy (local.get $hxPtr) (local.get $period) (local.get $yi) (local.get $topPtr))
            (call $fillRowGxy (local.get $hxPtr) (local.get $period) (i32.add (local.get $yi) (i32.const 1)) (local.get $botPtr))
          )
        )
        (i32.store (local.get $slotPtr) (local.get $yi))
      )
    )
    (call $scaleRowGxy (local.get $topPtr) (local.get $period) (local.get $ty) (local.get $scTopPtr))
    (call $scaleRowGxy (local.get $botPtr) (local.get $period) (f64.sub (local.get $ty) (f64.const 1.0)) (local.get $scBotPtr))
    (f64.mul
      (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
      (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))
    )
  )

  ;; Precomputes ring-invariant baseWet[y * width + x] from Float32 rainGrid (runs only on ring/size change).
  (func (export "buildBaseWet")
    (param $width i32)
    (param $height i32)
    (param $ns i32)
    (param $nu i32)
    (param $invWidth f64)
    (param $baseRainMm f64)
    (param $demandBase f64)
    (param $rainF32Ptr i32)
    (param $colAPtr i32)
    (param $colBPtr i32)
    (param $colFxPtr i32)
    (param $baseWetPtr i32)

    (local $x i32)
    (local $y i32)
    (local $gx f64)
    (local $gxFl f64)
    (local $i0 i32)
    (local $ia i32)
    (local $ib i32)
    (local $nsF64 f64)
    (local $nsBytes i32)
    (local $maxJ0 i32)
    (local $nuMinus1 f64)
    (local $hMinus1 f64)
    (local $uNorm f64)
    (local $gy f64)
    (local $j0 i32)
    (local $fy f64)
    (local $omFy f64)
    (local $r0Byte i32)
    (local $r1Byte i32)
    (local $rowByte i32)
    (local $fx f64)
    (local $omFx f64)
    (local $top f64)
    (local $bot f64)
    (local $rainMm f64)

    (local.set $nsF64 (f64.convert_i32_s (local.get $ns)))
    (local.set $x (i32.const 0))
    (block $dCol
      (loop $lCol
        (br_if $dCol (i32.ge_s (local.get $x) (local.get $width)))
        (local.set $gx (f64.mul (f64.mul (f64.convert_i32_s (local.get $x)) (local.get $invWidth)) (local.get $nsF64)))
        (local.set $gxFl (f64.floor (local.get $gx)))
        (local.set $i0 (i32.trunc_f64_s (local.get $gxFl)))
        (local.set $ia (select (i32.sub (local.get $i0) (local.get $ns)) (local.get $i0) (i32.ge_s (local.get $i0) (local.get $ns))))
        (local.set $ib (i32.add (local.get $ia) (i32.const 1)))
        (local.set $ib (select (i32.const 0) (local.get $ib) (i32.eq (local.get $ib) (local.get $ns))))
        (i32.store (i32.add (local.get $colAPtr) (i32.shl (local.get $x) (i32.const 2))) (i32.shl (local.get $ia) (i32.const 2)))
        (i32.store (i32.add (local.get $colBPtr) (i32.shl (local.get $x) (i32.const 2))) (i32.shl (local.get $ib) (i32.const 2)))
        (f64.store (i32.add (local.get $colFxPtr) (i32.shl (local.get $x) (i32.const 3))) (f64.sub (local.get $gx) (local.get $gxFl)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $lCol)
      )
    )

    (local.set $nsBytes (i32.shl (local.get $ns) (i32.const 2)))
    (local.set $maxJ0 (i32.sub (local.get $nu) (i32.const 2)))
    (local.set $nuMinus1 (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 1))))
    (local.set $hMinus1 (f64.convert_i32_s (i32.sub (local.get $height) (i32.const 1))))

    (local.set $y (i32.const 0))
    (block $dY
      (loop $lY
        (br_if $dY (i32.ge_s (local.get $y) (local.get $height)))
        (local.set $uNorm
          (if (result f64) (i32.eq (local.get $height) (i32.const 1))
            (then (f64.const 0.0))
            (else (f64.add (f64.const -1.0) (f64.div (f64.mul (f64.const 2.0) (f64.convert_i32_s (local.get $y))) (local.get $hMinus1))))
          )
        )
        (local.set $gy (f64.mul (f64.mul (f64.add (local.get $uNorm) (f64.const 1.0)) (f64.const 0.5)) (local.get $nuMinus1)))
        (local.set $j0 (i32.trunc_f64_s (f64.floor (local.get $gy))))
        (if (i32.lt_s (local.get $j0) (i32.const 0)) (then (local.set $j0 (i32.const 0))))
        (if (i32.gt_s (local.get $j0) (local.get $maxJ0)) (then (local.set $j0 (local.get $maxJ0))))
        (local.set $fy (f64.sub (local.get $gy) (f64.convert_i32_s (local.get $j0))))
        (local.set $omFy (f64.sub (f64.const 1.0) (local.get $fy)))
        (local.set $r0Byte (i32.add (local.get $rainF32Ptr) (i32.mul (local.get $j0) (local.get $nsBytes))))
        (local.set $r1Byte (i32.add (local.get $r0Byte) (local.get $nsBytes)))
        (local.set $rowByte (i32.add (local.get $baseWetPtr) (i32.shl (i32.mul (local.get $y) (local.get $width)) (i32.const 3))))

        (local.set $x (i32.const 0))
        (block $dX
          (loop $lX
            (br_if $dX (i32.ge_s (local.get $x) (local.get $width)))
            (local.set $ia (i32.load (i32.add (local.get $colAPtr) (i32.shl (local.get $x) (i32.const 2)))))
            (local.set $ib (i32.load (i32.add (local.get $colBPtr) (i32.shl (local.get $x) (i32.const 2)))))
            (local.set $fx (f64.load (i32.add (local.get $colFxPtr) (i32.shl (local.get $x) (i32.const 3)))))
            (local.set $omFx (f64.sub (f64.const 1.0) (local.get $fx)))
            (local.set $top
              (f64.add
                (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $r0Byte) (local.get $ia)))) (local.get $omFx))
                (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $r0Byte) (local.get $ib)))) (local.get $fx))
              )
            )
            (local.set $bot
              (f64.add
                (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $r1Byte) (local.get $ia)))) (local.get $omFx))
                (f64.mul (f64.promote_f32 (f32.load (i32.add (local.get $r1Byte) (local.get $ib)))) (local.get $fx))
              )
            )
            (local.set $rainMm (f64.mul (local.get $baseRainMm) (f64.add (f64.mul (local.get $top) (local.get $omFy)) (f64.mul (local.get $bot) (local.get $fy)))))
            (f64.store
              (i32.add (local.get $rowByte) (i32.shl (local.get $x) (i32.const 3)))
              (f64.div (local.get $rainMm) (f64.add (local.get $rainMm) (local.get $demandBase)))
            )
            (local.set $x (i32.add (local.get $x) (i32.const 1)))
            (br $lX)
          )
        )
        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $lY)
      )
    )
  )

  ;; Fused 2-octave synoptic fbm2 + cloud/precip evaluator (zero calls inside hot pixel loop).
  (func (export "evalWeatherBand")
    (param $width i32)
    (param $height i32)
    (param $px0 i32)
    (param $halfWidthM f64)
    (param $rimEffectM f64)
    (param $seasonWetDelta f64)
    (param $x0 f64)
    (param $y0 f64)
    (param $dx f64)
    (param $dy f64)
    (param $colFx0Ptr i32)
    (param $colFx1Ptr i32)
    (param $colTx0Ptr i32)
    (param $colU0Ptr i32)
    (param $colTx1Ptr i32)
    (param $colU1Ptr i32)
    (param $baseWetPtr i32)
    (param $cloudPtr i32)
    (param $precipPtr i32)

    (local $px1 i32)
    (local $x i32)
    (local $y i32)
    (local $hMinus1 f64)
    (local $uNorm f64)
    (local $distToRim f64)
    (local $tRim f64)
    (local $rimProx f64)
    (local $yy0 f64)

    (local $vX0 v128)
    (local $vDx v128)
    (local $vPf0 v128)
    (local $vZero v128)
    (local $vOne v128)
    (local $vHalf v128)
    (local $vTwo v128)
    (local $v1_5 v128)
    (local $vNegOne v128)
    (local $v0_01 v128)
    (local $v0_99 v128)
    (local $v0_45 v128)
    (local $v0_35 v128)
    (local $v0_08 v128)
    (local $v0_82 v128)
    (local $v0_55 v128)
    (local $v0_65 v128)
    (local $v0_72 v128)
    (local $v2_2 v128)
    (local $v0_02 v128)
    (local $v255 v128)
    (local $vIdx v128)
    (local $vX v128)
    (local $vR v128)
    (local $vFl v128)
    (local $vT v128)
    (local $vI32 v128)
    (local $off4 i32)
    (local $off8 i32)

    (local $vV0 v128)
    (local $vV1 v128)
    (local $vRimCloud v128)
    (local $vRimPrecip v128)
    (local $vSeasonWet v128)

    (local $c0a i32)
    (local $c0b i32)
    (local $c1a i32)
    (local $c1b i32)
    (local $rowOff i32)
    (local $rowWetByte i32)
    (local $rowCloudPtr i32)
    (local $rowPrecipPtr i32)
    (local $tailPending i32)
    (local $wEven i32)
    (local $isW1 i32)

    (local $p0 v128)
    (local $p1 v128)
    (local $vTx v128)
    (local $vSx v128)
    (local $vU v128)
    (local $vD00 v128)
    (local $vD10 v128)
    (local $vD01 v128)
    (local $vD11 v128)
    (local $vA v128)
    (local $vB v128)
    (local $vN0 v128)
    (local $vN1 v128)
    (local $vSyn01 v128)
    (local $vWet v128)
    (local $vCloud v128)
    (local $vDrive v128)
    (local $vPrecip v128)

    ;; Step 1: Precompute per-column synoptic LUTs in f64x2 SIMD (storing 16B byte offsets fx << 4!).
    (local.set $px1 (i32.shl (local.get $px0) (i32.const 1)))
    (local.set $vX0 (f64x2.splat (local.get $x0)))
    (local.set $vDx (f64x2.splat (local.get $dx)))
    (local.set $vPf0 (f64x2.splat (f64.convert_i32_s (local.get $px0))))
    (local.set $vZero (f64x2.splat (f64.const 0.0)))
    (local.set $vOne (f64x2.splat (f64.const 1.0)))
    (local.set $vHalf (f64x2.splat (f64.const 0.5)))
    (local.set $vTwo (f64x2.splat (f64.const 2.0)))
    (local.set $vIdx (v128.const f64x2 0.0 1.0))

    (local.set $x (i32.const 0))
    (block $dCol
      (loop $lCol
        (br_if $dCol (i32.ge_s (local.get $x) (local.get $width)))
        (local.set $vX (f64x2.add (local.get $vX0) (f64x2.mul (local.get $vIdx) (local.get $vDx))))
        (local.set $vR (f64x2.sub (local.get $vX) (f64x2.mul (f64x2.floor (f64x2.div (local.get $vX) (local.get $vPf0))) (local.get $vPf0))))
        (local.set $vR (f64x2.add (local.get $vR) (v128.and (local.get $vPf0) (f64x2.lt (local.get $vR) (local.get $vZero)))))
        (local.set $vR (f64x2.sub (local.get $vR) (v128.and (local.get $vPf0) (f64x2.ge (local.get $vR) (local.get $vPf0)))))
        (local.set $vX
          (f64x2.add
            (v128.bitselect (local.get $vX) (local.get $vR) (v128.and (f64x2.ge (local.get $vX) (local.get $vZero)) (f64x2.lt (local.get $vX) (local.get $vPf0))))
            (local.get $vZero)
          )
        )

        (local.set $off4 (i32.shl (local.get $x) (i32.const 2)))
        (local.set $off8 (i32.shl (local.get $x) (i32.const 3)))

        (local.set $vFl (f64x2.floor (local.get $vX)))
        (local.set $vT (f64x2.sub (local.get $vX) (local.get $vFl)))
        (local.set $vI32 (i32x4.shl (i32x4.trunc_sat_f64x2_s_zero (local.get $vFl)) (i32.const 4)))
        (i32.store (i32.add (local.get $colFx0Ptr) (local.get $off4)) (i32x4.extract_lane 0 (local.get $vI32)))
        (i32.store offset=4 (i32.add (local.get $colFx0Ptr) (local.get $off4)) (i32x4.extract_lane 1 (local.get $vI32)))
        (v128.store (i32.add (local.get $colTx0Ptr) (local.get $off8)) (local.get $vT))
        (v128.store (i32.add (local.get $colU0Ptr) (local.get $off8)) (call $fade2 (local.get $vT)))

        (local.set $vX (f64x2.mul (local.get $vX) (local.get $vTwo)))
        (local.set $vFl (f64x2.floor (local.get $vX)))
        (local.set $vT (f64x2.sub (local.get $vX) (local.get $vFl)))
        (local.set $vI32 (i32x4.shl (i32x4.trunc_sat_f64x2_s_zero (local.get $vFl)) (i32.const 4)))
        (i32.store (i32.add (local.get $colFx1Ptr) (local.get $off4)) (i32x4.extract_lane 0 (local.get $vI32)))
        (i32.store offset=4 (i32.add (local.get $colFx1Ptr) (local.get $off4)) (i32x4.extract_lane 1 (local.get $vI32)))
        (v128.store (i32.add (local.get $colTx1Ptr) (local.get $off8)) (local.get $vT))
        (v128.store (i32.add (local.get $colU1Ptr) (local.get $off8)) (call $fade2 (local.get $vT)))

        (local.set $vIdx (f64x2.add (local.get $vIdx) (local.get $vTwo)))
        (local.set $x (i32.add (local.get $x) (i32.const 2)))
        (br $lCol)
      )
    )

    (local.set $isW1 (i32.eq (local.get $width) (i32.const 1)))
    (if (local.get $isW1)
      (then
        (i32.store offset=4 (local.get $colFx0Ptr) (i32.load (local.get $colFx0Ptr)))
        (i32.store offset=4 (local.get $colFx1Ptr) (i32.load (local.get $colFx1Ptr)))
        (f64.store offset=8 (local.get $colTx0Ptr) (f64.load (local.get $colTx0Ptr)))
        (f64.store offset=8 (local.get $colU0Ptr) (f64.load (local.get $colU0Ptr)))
        (f64.store offset=8 (local.get $colTx1Ptr) (f64.load (local.get $colTx1Ptr)))
        (f64.store offset=8 (local.get $colU1Ptr) (f64.load (local.get $colU1Ptr)))
      )
    )

    ;; Step 2: Initialize row double-buffer state slots at 56576 & 56592.
    (i32.store (i32.const 56576) (i32.const -2147483647))
    (i32.store (i32.const 56580) (i32.const 7168))
    (i32.store (i32.const 56584) (i32.const 11296))
    (i32.store (i32.const 56592) (i32.const -2147483647))
    (i32.store (i32.const 56596) (i32.const 23680))
    (i32.store (i32.const 56600) (i32.const 31904))

    (local.set $hMinus1 (f64.convert_i32_s (i32.sub (local.get $height) (i32.const 1))))
    (local.set $vSeasonWet (f64x2.splat (local.get $seasonWetDelta)))
    (local.set $v1_5 (f64x2.splat (f64.const 1.5)))
    (local.set $vNegOne (f64x2.splat (f64.const -1.0)))
    (local.set $v0_01 (f64x2.splat (f64.const 0.01)))
    (local.set $v0_99 (f64x2.splat (f64.const 0.99)))
    (local.set $v0_45 (f64x2.splat (f64.const 0.45)))
    (local.set $v0_35 (f64x2.splat (f64.const 0.35)))
    (local.set $v0_08 (f64x2.splat (f64.const 0.08)))
    (local.set $v0_82 (f64x2.splat (f64.const 0.82)))
    (local.set $v0_55 (f64x2.splat (f64.const 0.55)))
    (local.set $v0_65 (f64x2.splat (f64.const 0.65)))
    (local.set $v0_72 (f64x2.splat (f64.const 0.72)))
    (local.set $v2_2 (f64x2.splat (f64.const 2.2)))
    (local.set $v0_02 (f64x2.splat (f64.const 0.02)))
    (local.set $v255 (f64x2.splat (f64.const 255.0)))
    (local.set $wEven (i32.and (local.get $width) (i32.const -2)))

    (local.set $y (i32.const 0))
    (block $dY
      (loop $lY
        (br_if $dY (i32.ge_s (local.get $y) (local.get $height)))

        (local.set $uNorm
          (if (result f64) (i32.eq (local.get $height) (i32.const 1))
            (then (f64.const 0.0))
            (else (f64.add (f64.const -1.0) (f64.div (f64.mul (f64.const 2.0) (f64.convert_i32_s (local.get $y))) (local.get $hMinus1))))
          )
        )
        (local.set $distToRim (f64.max (f64.const 0.0) (f64.sub (local.get $halfWidthM) (f64.mul (f64.abs (local.get $uNorm)) (local.get $halfWidthM)))))
        (local.set $tRim
          (if (result f64) (f64.gt (local.get $rimEffectM) (f64.const 0.0))
            (then (f64.min (f64.max (f64.div (local.get $distToRim) (local.get $rimEffectM)) (f64.const 0.0)) (f64.const 1.0)))
            (else (f64.const 1.0))
          )
        )
        (local.set $rimProx (f64.sub (f64.const 1.0) (f64.mul (f64.mul (local.get $tRim) (local.get $tRim)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tRim))))))
        (local.set $vRimCloud (f64x2.splat (f64.mul (f64.const 0.42) (local.get $rimProx))))
        (local.set $vRimPrecip (f64x2.splat (f64.mul (local.get $rimProx) (f64.const 0.12))))

        (local.set $yy0 (f64.add (f64.add (local.get $y0) (f64.mul (f64.convert_i32_s (local.get $y)) (local.get $dy))) (f64.const 0.0)))
        (local.set $vV0 (f64x2.splat (call $prepOctRow (i32.const 56576) (i32.const 4096) (local.get $px0) (local.get $yy0) (i32.const 15424) (i32.const 19552))))
        (local.set $vV1 (f64x2.splat (call $prepOctRow (i32.const 56592) (i32.const 5120) (local.get $px1) (f64.mul (local.get $yy0) (f64.const 2.0)) (i32.const 40128) (i32.const 48352))))

        ;; Inner f64x2 SIMD pixel loop: zero calls, interleaved v128 loads + i64x2.shuffle!
        (local.set $rowOff (i32.mul (local.get $y) (local.get $width)))
        (local.set $rowWetByte (i32.add (local.get $baseWetPtr) (i32.shl (local.get $rowOff) (i32.const 3))))
        (local.set $rowCloudPtr (i32.add (local.get $cloudPtr) (local.get $rowOff)))
        (local.set $rowPrecipPtr (i32.add (local.get $precipPtr) (local.get $rowOff)))
        (local.set $tailPending (i32.and (local.get $width) (i32.const 1)))
        (local.set $x (i32.const 0))

        (block $dX
          (loop $lX
            (if (i32.ge_s (local.get $x) (local.get $wEven))
              (then
                (br_if $dX (i32.eqz (local.get $tailPending)))
                (local.set $tailPending (i32.const 0))
                (local.set $x (select (i32.const 0) (i32.sub (local.get $width) (i32.const 2)) (local.get $isW1)))
              )
            )

            (local.set $off4 (i32.shl (local.get $x) (i32.const 2)))
            (local.set $off8 (i32.shl (local.get $x) (i32.const 3)))

            ;; Octave 0 branchless streaming load + dot (zero mispredicted cell branches!).
            (local.set $c0a (i32.load (i32.add (local.get $colFx0Ptr) (local.get $off4))))
            (local.set $c0b (i32.load offset=4 (i32.add (local.get $colFx0Ptr) (local.get $off4))))
            (local.set $vTx (v128.load align=8 (i32.add (local.get $colTx0Ptr) (local.get $off8))))
            (local.set $vSx (f64x2.sub (local.get $vTx) (local.get $vOne)))
            (local.set $vU (v128.load align=8 (i32.add (local.get $colU0Ptr) (local.get $off8))))

            (local.set $p0 (v128.load offset=15424 (local.get $c0a)))
            (local.set $p1 (v128.load offset=15424 (local.get $c0b)))
            (local.set $vD00
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vTx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $p0 (v128.load offset=15440 (local.get $c0a)))
            (local.set $p1 (v128.load offset=15440 (local.get $c0b)))
            (local.set $vD10
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vSx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $vA (f64x2.add (local.get $vD00) (f64x2.mul (local.get $vU) (f64x2.sub (local.get $vD10) (local.get $vD00)))))

            (local.set $p0 (v128.load offset=19552 (local.get $c0a)))
            (local.set $p1 (v128.load offset=19552 (local.get $c0b)))
            (local.set $vD01
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vTx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $p0 (v128.load offset=19568 (local.get $c0a)))
            (local.set $p1 (v128.load offset=19568 (local.get $c0b)))
            (local.set $vD11
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vSx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $vB (f64x2.add (local.get $vD01) (f64x2.mul (local.get $vU) (f64x2.sub (local.get $vD11) (local.get $vD01)))))
            (local.set $vN0 (f64x2.add (local.get $vA) (f64x2.mul (local.get $vV0) (f64x2.sub (local.get $vB) (local.get $vA)))))

            ;; Octave 1 branchless streaming load + dot (saves 8 live v128 regs -> zero NEON spills).
            (local.set $c1a (i32.load (i32.add (local.get $colFx1Ptr) (local.get $off4))))
            (local.set $c1b (i32.load offset=4 (i32.add (local.get $colFx1Ptr) (local.get $off4))))
            (local.set $vTx (v128.load align=8 (i32.add (local.get $colTx1Ptr) (local.get $off8))))
            (local.set $vSx (f64x2.sub (local.get $vTx) (local.get $vOne)))
            (local.set $vU (v128.load align=8 (i32.add (local.get $colU1Ptr) (local.get $off8))))

            (local.set $p0 (v128.load offset=40128 (local.get $c1a)))
            (local.set $p1 (v128.load offset=40128 (local.get $c1b)))
            (local.set $vD00
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vTx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $p0 (v128.load offset=40144 (local.get $c1a)))
            (local.set $p1 (v128.load offset=40144 (local.get $c1b)))
            (local.set $vD10
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vSx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $vA (f64x2.add (local.get $vD00) (f64x2.mul (local.get $vU) (f64x2.sub (local.get $vD10) (local.get $vD00)))))

            (local.set $p0 (v128.load offset=48352 (local.get $c1a)))
            (local.set $p1 (v128.load offset=48352 (local.get $c1b)))
            (local.set $vD01
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vTx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $p0 (v128.load offset=48368 (local.get $c1a)))
            (local.set $p1 (v128.load offset=48368 (local.get $c1b)))
            (local.set $vD11
              (f64x2.add
                (f64x2.mul (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $p0) (local.get $p1)) (local.get $vSx))
                (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $p0) (local.get $p1))
              )
            )
            (local.set $vB (f64x2.add (local.get $vD01) (f64x2.mul (local.get $vU) (f64x2.sub (local.get $vD11) (local.get $vD01)))))
            (local.set $vN1 (f64x2.add (local.get $vA) (f64x2.mul (local.get $vV1) (f64x2.sub (local.get $vB) (local.get $vA)))))

            ;; Combine octaves + evaluate cloud & precip + 4-op exact Math.round(v * 255).
            (local.set $vSyn01
              (f64x2.add
                (local.get $vHalf)
                (f64x2.mul
                  (local.get $vHalf)
                  (f64x2.min
                    (f64x2.max
                      (f64x2.div (f64x2.add (local.get $vN0) (f64x2.mul (local.get $vHalf) (local.get $vN1))) (local.get $v1_5))
                      (local.get $vNegOne)
                    )
                    (local.get $vOne)
                  )
                )
              )
            )

            (local.set $vWet
              (f64x2.min
                (f64x2.max
                  (f64x2.add (v128.load align=8 (i32.add (local.get $rowWetByte) (local.get $off8))) (local.get $vSeasonWet))
                  (local.get $v0_01)
                )
                (local.get $v0_99)
              )
            )

            ;; baseCloud >= 0 and rimCloud >= 0 -> sum >= 0 always; only upper clamp to 1.0 needed.
            (local.set $vCloud
              (f64x2.min
                (f64x2.add
                  (f64x2.min
                    (f64x2.max
                      (f64x2.sub
                        (f64x2.add (f64x2.mul (local.get $vSyn01) (local.get $v0_45)) (f64x2.mul (local.get $vWet) (local.get $v0_35)))
                        (local.get $v0_08)
                      )
                      (local.get $vZero)
                    )
                    (local.get $v0_82)
                  )
                  (local.get $vRimCloud)
                )
                (local.get $vOne)
              )
            )

            (local.set $vDrive
              (f64x2.add
                (f64x2.add (f64x2.mul (local.get $vSyn01) (local.get $v0_55)) (f64x2.mul (local.get $vWet) (local.get $v0_65)))
                (local.get $vRimPrecip)
              )
            )
            (local.set $vPrecip
              (v128.and
                (f64x2.min
                  (f64x2.max (f64x2.mul (f64x2.sub (local.get $vDrive) (local.get $v0_72)) (local.get $v2_2)) (local.get $v0_02))
                  (local.get $vOne)
                )
                (f64x2.gt (local.get $vDrive) (local.get $v0_72))
              )
            )

            ;; 4-op exact JS Math.round(v * 255) for v in [0, 1] (zero floor, zero store branch — +8B tail pad handles width==1).
            (local.set $vT (f64x2.mul (local.get $vCloud) (local.get $v255)))
            (local.set $vI32
              (i32x4.trunc_sat_f64x2_s_zero
                (v128.and (f64x2.add (local.get $vT) (local.get $vHalf)) (f64x2.ge (local.get $vT) (local.get $vHalf)))
              )
            )
            (i32.store16 align=1
              (i32.add (local.get $rowCloudPtr) (local.get $x))
              (i32.or (i32x4.extract_lane 0 (local.get $vI32)) (i32.shl (i32x4.extract_lane 1 (local.get $vI32)) (i32.const 8)))
            )

            (local.set $vT (f64x2.mul (local.get $vPrecip) (local.get $v255)))
            (local.set $vI32
              (i32x4.trunc_sat_f64x2_s_zero
                (v128.and (f64x2.add (local.get $vT) (local.get $vHalf)) (f64x2.ge (local.get $vT) (local.get $vHalf)))
              )
            )
            (i32.store16 align=1
              (i32.add (local.get $rowPrecipPtr) (local.get $x))
              (i32.or (i32x4.extract_lane 0 (local.get $vI32)) (i32.shl (i32x4.extract_lane 1 (local.get $vI32)) (i32.const 8)))
            )

            (local.set $x (i32.add (local.get $x) (i32.const 2)))
            (br_if $lX (i32.lt_s (local.get $x) (local.get $wEven)))
            (br_if $lX (local.get $tailPending))
          )
        )

        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $lY)
      )
    )
  )
)

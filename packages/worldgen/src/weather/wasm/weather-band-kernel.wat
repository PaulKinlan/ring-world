(module
  ;; Synchronous <= 4,096 B WAT/WASM band kernel for worldgen sampleWeatherBand(width, height).
  ;; Matches sampleWeatherBandTs in packages/worldgen/src/weather/field.ts bit-for-bit.
  (memory (export "mem") 8 256)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (local $t f64)
    (local.set $t (f64.max (local.get $x) (local.get $lo)))
    (f64.min (local.get $t) (local.get $hi))
  )

  (func $round255 (param $v f64) (result i32)
    (local $scaled f64)
    (local $fl f64)
    (local.set $scaled (f64.mul (local.get $v) (f64.const 255.0)))
    (local.set $fl (f64.floor (local.get $scaled)))
    (i32.trunc_f64_s
      (f64.add
        (local.get $fl)
        (select
          (f64.const 1.0)
          (f64.const 0.0)
          (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
        )
      )
    )
  )

  ;; Precomputes per-column bilinear grid indices and fraction for (width, ns).
  (func (export "fillColLut")
    (param $width i32)
    (param $ns i32)
    (param $invWidth f64)
    (param $colAPtr i32)
    (param $colBPtr i32)
    (param $colFxPtr i32)
    (local $x i32)
    (local $gx f64)
    (local $gxFl f64)
    (local $i0 i32)
    (local $ia i32)
    (local $ib i32)
    (local $nsF64 f64)

    (local.set $nsF64 (f64.convert_i32_s (local.get $ns)))
    (local.set $x (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $x) (local.get $width)))
        (local.set $gx
          (f64.mul
            (f64.mul (f64.convert_i32_s (local.get $x)) (local.get $invWidth))
            (local.get $nsF64)
          )
        )
        (local.set $gxFl (f64.floor (local.get $gx)))
        (local.set $i0 (i32.trunc_f64_s (local.get $gxFl)))
        (local.set $ia
          (if (result i32) (i32.ge_s (local.get $i0) (local.get $ns))
            (then (i32.sub (local.get $i0) (local.get $ns)))
            (else (local.get $i0))
          )
        )
        (local.set $ib (i32.add (local.get $ia) (i32.const 1)))
        (if (i32.eq (local.get $ib) (local.get $ns))
          (then (local.set $ib (i32.const 0)))
        )
        (i32.store
          (i32.add (local.get $colAPtr) (i32.shl (local.get $x) (i32.const 2)))
          (local.get $ia)
        )
        (i32.store
          (i32.add (local.get $colBPtr) (i32.shl (local.get $x) (i32.const 2)))
          (local.get $ib)
        )
        (f64.store
          (i32.add (local.get $colFxPtr) (i32.shl (local.get $x) (i32.const 3)))
          (f64.sub (local.get $gx) (local.get $gxFl))
        )
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $loop)
      )
    )
  )

  ;; Evaluates the full weather cloud + precipitation byte band in linear memory.
  (func (export "evalWeatherBand")
    (param $width i32)
    (param $height i32)
    (param $ns i32)
    (param $nu i32)
    (param $halfWidthM f64)
    (param $rimEffectM f64)
    (param $baseRainMm f64)
    (param $demandBase f64)
    (param $seasonWetDelta f64)
    (param $rainPtr i32)
    (param $colAPtr i32)
    (param $colBPtr i32)
    (param $colFxPtr i32)
    (param $synPtr i32)
    (param $cloudPtr i32)
    (param $precipPtr i32)

    (local $y i32)
    (local $x i32)
    (local $uNorm f64)
    (local $distToRim f64)
    (local $tRim f64)
    (local $rimProx f64)
    (local $rimCloudTerm f64)
    (local $rimPrecipTerm f64)
    (local $gy f64)
    (local $j0 i32)
    (local $maxJ0 i32)
    (local $fy f64)
    (local $oneMinusFy f64)
    (local $r0Byte i32)
    (local $r1Byte i32)
    (local $nsBytes i32)
    (local $rowOff i32)
    (local $idx i32)
    (local $ia3 i32)
    (local $ib3 i32)
    (local $fx f64)
    (local $omfx f64)
    (local $top f64)
    (local $bot f64)
    (local $rainMm f64)
    (local $baseWet f64)
    (local $wetness f64)
    (local $syn01 f64)
    (local $baseCloud f64)
    (local $cloud f64)
    (local $wetDrive f64)
    (local $precip f64)
    (local $heightMinus1 f64)
    (local $nuMinus1 f64)

    (local.set $nsBytes (i32.shl (local.get $ns) (i32.const 3)))
    (local.set $maxJ0 (i32.sub (local.get $nu) (i32.const 2)))
    (local.set $nuMinus1 (f64.convert_i32_s (i32.sub (local.get $nu) (i32.const 1))))
    (local.set $heightMinus1 (f64.convert_i32_s (i32.sub (local.get $height) (i32.const 1))))

    (local.set $y (i32.const 0))
    (block $doneY
      (loop $loopY
        (br_if $doneY (i32.ge_s (local.get $y) (local.get $height)))

        (local.set $uNorm
          (if (result f64) (i32.eq (local.get $height) (i32.const 1))
            (then (f64.const 0.0))
            (else
              (f64.add
                (f64.const -1.0)
                (f64.div
                  (f64.mul (f64.const 2.0) (f64.convert_i32_s (local.get $y)))
                  (local.get $heightMinus1)
                )
              )
            )
          )
        )
        (local.set $distToRim
          (f64.max
            (f64.const 0.0)
            (f64.sub
              (local.get $halfWidthM)
              (f64.mul (f64.abs (local.get $uNorm)) (local.get $halfWidthM))
            )
          )
        )
        (local.set $tRim
          (if (result f64) (f64.gt (local.get $rimEffectM) (f64.const 0.0))
            (then
              (call $clamp
                (f64.div (local.get $distToRim) (local.get $rimEffectM))
                (f64.const 0.0)
                (f64.const 1.0)
              )
            )
            (else (f64.const 1.0))
          )
        )
        (local.set $rimProx
          (f64.sub
            (f64.const 1.0)
            (f64.mul
              (f64.mul (local.get $tRim) (local.get $tRim))
              (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $tRim)))
            )
          )
        )
        (local.set $rimCloudTerm (f64.mul (f64.const 0.42) (local.get $rimProx)))
        (local.set $rimPrecipTerm (f64.mul (local.get $rimProx) (f64.const 0.12)))

        (local.set $gy
          (f64.mul
            (f64.mul (f64.add (local.get $uNorm) (f64.const 1.0)) (f64.const 0.5))
            (local.get $nuMinus1)
          )
        )
        (local.set $j0 (i32.trunc_f64_s (f64.floor (local.get $gy))))
        (if (i32.gt_s (local.get $j0) (local.get $maxJ0))
          (then (local.set $j0 (local.get $maxJ0)))
        )
        (local.set $fy (f64.sub (local.get $gy) (f64.convert_i32_s (local.get $j0))))
        (local.set $oneMinusFy (f64.sub (f64.const 1.0) (local.get $fy)))
        (local.set $r0Byte
          (i32.add (local.get $rainPtr) (i32.mul (local.get $j0) (local.get $nsBytes)))
        )
        (local.set $r1Byte (i32.add (local.get $r0Byte) (local.get $nsBytes)))
        (local.set $rowOff (i32.mul (local.get $y) (local.get $width)))

        (local.set $x (i32.const 0))
        (block $doneX
          (loop $loopX
            (br_if $doneX (i32.ge_s (local.get $x) (local.get $width)))

            (local.set $ia3
              (i32.shl
                (i32.load (i32.add (local.get $colAPtr) (i32.shl (local.get $x) (i32.const 2))))
                (i32.const 3)
              )
            )
            (local.set $ib3
              (i32.shl
                (i32.load (i32.add (local.get $colBPtr) (i32.shl (local.get $x) (i32.const 2))))
                (i32.const 3)
              )
            )
            (local.set $fx
              (f64.load (i32.add (local.get $colFxPtr) (i32.shl (local.get $x) (i32.const 3))))
            )
            (local.set $omfx (f64.sub (f64.const 1.0) (local.get $fx)))

            (local.set $top
              (f64.add
                (f64.mul (f64.load (i32.add (local.get $r0Byte) (local.get $ia3))) (local.get $omfx))
                (f64.mul (f64.load (i32.add (local.get $r0Byte) (local.get $ib3))) (local.get $fx))
              )
            )
            (local.set $bot
              (f64.add
                (f64.mul (f64.load (i32.add (local.get $r1Byte) (local.get $ia3))) (local.get $omfx))
                (f64.mul (f64.load (i32.add (local.get $r1Byte) (local.get $ib3))) (local.get $fx))
              )
            )
            (local.set $rainMm
              (f64.mul
                (local.get $baseRainMm)
                (f64.add
                  (f64.mul (local.get $top) (local.get $oneMinusFy))
                  (f64.mul (local.get $bot) (local.get $fy))
                )
              )
            )
            (local.set $baseWet
              (f64.div (local.get $rainMm) (f64.add (local.get $rainMm) (local.get $demandBase)))
            )
            (local.set $wetness
              (call $clamp
                (f64.add (local.get $baseWet) (local.get $seasonWetDelta))
                (f64.const 0.01)
                (f64.const 0.99)
              )
            )

            (local.set $idx (i32.add (local.get $rowOff) (local.get $x)))
            (local.set $syn01
              (f64.add
                (f64.const 0.5)
                (f64.mul
                  (f64.const 0.5)
                  (f64.load (i32.add (local.get $synPtr) (i32.shl (local.get $idx) (i32.const 3))))
                )
              )
            )

            (local.set $baseCloud
              (call $clamp
                (f64.sub
                  (f64.add
                    (f64.mul (local.get $syn01) (f64.const 0.45))
                    (f64.mul (local.get $wetness) (f64.const 0.35))
                  )
                  (f64.const 0.08)
                )
                (f64.const 0.0)
                (f64.const 0.82)
              )
            )
            (local.set $cloud
              (call $clamp
                (f64.add (local.get $baseCloud) (local.get $rimCloudTerm))
                (f64.const 0.0)
                (f64.const 1.0)
              )
            )

            (local.set $wetDrive
              (f64.add
                (f64.add
                  (f64.mul (local.get $syn01) (f64.const 0.55))
                  (f64.mul (local.get $wetness) (f64.const 0.65))
                )
                (local.get $rimPrecipTerm)
              )
            )
            (if (f64.le (local.get $wetDrive) (f64.const 0.72))
              (then (local.set $precip (f64.const 0.0)))
              (else
                (local.set $precip
                  (call $clamp
                    (f64.mul (f64.sub (local.get $wetDrive) (f64.const 0.72)) (f64.const 2.2))
                    (f64.const 0.02)
                    (f64.const 1.0)
                  )
                )
                (if (f64.lt (local.get $precip) (f64.const 1e-4))
                  (then (local.set $precip (f64.const 0.0)))
                )
              )
            )

            (i32.store8
              (i32.add (local.get $cloudPtr) (local.get $idx))
              (call $round255 (local.get $cloud))
            )
            (i32.store8
              (i32.add (local.get $precipPtr) (local.get $idx))
              (call $round255 (local.get $precip))
            )

            (local.set $x (i32.add (local.get $x) (i32.const 1)))
            (br $loopX)
          )
        )

        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $loopY)
      )
    )
  )
)

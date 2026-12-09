;; Zero-import synchronous WAT/WASM kernel for @arcward/worldgen ecology grid & forcing
;; (`packages/worldgen/src/ecology/{grid,food-web,season}.ts`).
;; Must stay <= 4,096 B with zero external imports and fixed static linear memory (4 pages = 256 KiB).
;;
;; Memory map [0 .. 262,144):
;;   [    0 ..   256): spOptTempC (32 x f64)
;;   [  256 ..   512): spTempDenom (32 x f64, max(4, tempToleranceC * 1.5))
;;   [  512 ..   768): spOptWetQ16 (32 x f64)
;;   [  768 ..   800): spHabitatId (32 x u8: 0=land, 1=sea, 2=air, 3=wall)
;;   [  800 ..   864): outOptTempTenths (32 x i16)
;;   [  864 ..   928): outInvTempTolQ16 (32 x u16)
;;   [  928 ..   992): spTempTolC (32 x f64) -- NOTE: 32*8 = 256 -> at [1024..1280)
;;   [ 1024 ..  1280): spTempTolC (32 x f64)
;;   [ 1280 ..  1296): seasonOut (4 x i32: phaseQ16, tempDeltaC, wetScaleQ16, growthScaleQ16)
;;   [ 1344 ..  1600): spFloatIn (32 x f64, Q16 unit floats 0..1)
;;   [ 1600 ..  1664): outQ16 (32 x u16)
;;   [ 4096 ..  8192): cellTempC (512 x f64)
;;   [ 8192 .. 12288): cellWetQ16 (512 x f64)
;;   [12288 .. 16384): cellLandQ16 (512 x f64)
;;   [16384 .. 49152): outSuitQ16 (512 * 32 = 16,384 x u16)
;;   [65536 ..262144): stridedMassScratch (up to 98,304 x u16 for i64 reduction)
(module
  (memory (export "mem") 4 4)

  ;; Exact JavaScript Math.round(x) semantics for finite float64 inputs.
  (func $jsRound (param $x f64) (result f64)
    (local $fl f64)
    (local $cl f64)
    (if (result f64) (f64.ge (local.get $x) (f64.const 0.0))
      (then
        (if (result f64) (f64.ge (local.get $x) (f64.const 4503599627370496.0))
          (then (local.get $x))
          (else
            (local.set $fl (f64.floor (local.get $x)))
            (select
              (f64.add (local.get $fl) (f64.const 1.0))
              (local.get $fl)
              (f64.ge (f64.sub (local.get $x) (local.get $fl)) (f64.const 0.5))
            )
          )
        )
      )
      (else
        (if (result f64) (f64.le (local.get $x) (f64.const -4503599627370496.0))
          (then (local.get $x))
          (else
            (local.set $cl (f64.ceil (local.get $x)))
            (select
              (f64.sub (local.get $cl) (f64.const 1.0))
              (local.get $cl)
              (f64.gt (f64.sub (local.get $cl) (local.get $x)) (f64.const 0.5))
            )
          )
        )
      )
    )
  )

  ;; FreeBSD fdlibm kernelSin(x, y, iy) matching packages/detmath/src/trig.ts bit-for-bit.
  (func $kernelSin (param $x f64) (param $y f64) (param $iy i32) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $v f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    ;; r = S2 + z*(S3 + z*S4) + z*w*(S5 + z*S6)
    (local.set $r
      (f64.add
        (f64.add
          (f64.const 0.00833333333332249)
          (f64.mul
            (local.get $z)
            (f64.add
              (f64.const -0.0001984126982985795)
              (f64.mul (local.get $z) (f64.const 0.0000027557313707070068))
            )
          )
        )
        (f64.mul
          (f64.mul (local.get $z) (local.get $w))
          (f64.add
            (f64.const -2.5050760253406863e-8)
            (f64.mul (local.get $z) (f64.const 1.58969099521155e-10))
          )
        )
      )
    )
    (local.set $v (f64.mul (local.get $z) (local.get $x)))
    (if (result f64) (i32.eqz (local.get $iy))
      (then
        (f64.add
          (local.get $x)
          (f64.mul (local.get $v) (f64.add (f64.const -0.16666666666666632) (f64.mul (local.get $z) (local.get $r))))
        )
      )
      (else
        (f64.sub
          (local.get $x)
          (f64.sub
            (f64.sub
              (f64.mul
                (local.get $z)
                (f64.sub
                  (f64.mul (f64.const 0.5) (local.get $y))
                  (f64.mul (local.get $v) (local.get $r))
                )
              )
              (local.get $y)
            )
            (f64.mul (local.get $v) (f64.const -0.16666666666666632))
          )
        )
      )
    )
  )

  ;; FreeBSD fdlibm kernelCos(x, y) matching packages/detmath/src/trig.ts bit-for-bit.
  (func $kernelCos (param $x f64) (param $y f64) (result f64)
    (local $z f64)
    (local $w f64)
    (local $r f64)
    (local $hz f64)
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $w (f64.mul (local.get $z) (local.get $z)))
    ;; r = z*(C1 + z*(C2 + z*C3)) + w*w*(C4 + z*(C5 + z*C6))
    (local.set $r
      (f64.add
        (f64.mul
          (local.get $z)
          (f64.add
            (f64.const 0.0416666666666666)
            (f64.mul
              (local.get $z)
              (f64.add
                (f64.const -0.001388888888887411)
                (f64.mul (local.get $z) (f64.const 0.00002480158728947673))
              )
            )
          )
        )
        (f64.mul
          (f64.mul (local.get $w) (local.get $w))
          (f64.add
            (f64.const -2.7557314351390663e-7)
            (f64.mul
              (local.get $z)
              (f64.add
                (f64.const 2.087572321298175e-9)
                (f64.mul (local.get $z) (f64.const -1.1359647557788195e-11))
              )
            )
          )
        )
      )
    )
    (local.set $hz (f64.mul (f64.const 0.5) (local.get $z)))
    (local.set $w (f64.sub (f64.const 1.0) (local.get $hz)))
    (f64.add
      (local.get $w)
      (f64.add
        (f64.sub (f64.sub (f64.const 1.0) (local.get $w)) (local.get $hz))
        (f64.sub (f64.mul (local.get $z) (local.get $r)) (f64.mul (local.get $x) (local.get $y)))
      )
    )
  )

  ;; Packs spOptTempC[i] -> outOptTempTenths[i] (i16) and spTempTolC[i] -> outInvTempTolQ16[i] (u16),
  ;; plus spTempDenom[i] = max(4, tempToleranceC * 1.5), for i in [0, spCount).
  (func (export "packSpeciesSuitParams") (param $spCount i32)
    (local $i i32)
    (local $offF i32)
    (local $optT f64)
    (local $tol f64)
    (local $denom f64)
    (local $invTol f64)
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $spCount))
        (then
          (local.set $offF (i32.shl (local.get $i) (i32.const 3)))
          (local.set $optT (f64.load (local.get $offF)))
          (local.set $tol (f64.load (i32.add (i32.const 1024) (local.get $offF))))

          ;; outOptTempTenths[i] = round(optT * 10)
          (i32.store16
            (i32.add (i32.const 800) (i32.shl (local.get $i) (i32.const 1)))
            (i32.trunc_f64_s (call $jsRound (f64.mul (local.get $optT) (f64.const 10.0))))
          )

          ;; spTempDenom[i] = max(4.0, tol * 1.5)
          (local.set $denom (f64.max (f64.const 4.0) (f64.mul (local.get $tol) (f64.const 1.5))))
          (f64.store (i32.add (i32.const 256) (local.get $offF)) (local.get $denom))

          ;; invTempTolQ16[i] = clamp(round(65536 / max(40, tol * 15)), 1, 65535)
          (local.set $invTol
            (call $jsRound
              (f64.div
                (f64.const 65536.0)
                (f64.max (f64.const 40.0) (f64.mul (local.get $tol) (f64.const 15.0)))
              )
            )
          )
          (local.set $invTol (f64.max (f64.const 1.0) (f64.min (f64.const 65535.0) (local.get $invTol))))
          (i32.store16
            (i32.add (i32.const 864) (i32.shl (local.get $i) (i32.const 1)))
            (i32.trunc_f64_s (local.get $invTol))
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  ;; Converts spFloatIn[0..count-1] in [0, 1] -> outQ16[0..count-1] matching JS toQ16(x).
  (func (export "quantiseFloatBatchQ16") (param $count i32)
    (local $i i32)
    (local $v f64)
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $v (f64.load (i32.add (i32.const 1344) (i32.shl (local.get $i) (i32.const 3)))))
          (local.set $v (f64.max (f64.const 0.0) (f64.min (f64.const 1.0) (local.get $v))))
          (local.set $v (call $jsRound (f64.mul (local.get $v) (f64.const 65536.0))))
          (local.set $v (f64.max (f64.const 0.0) (f64.min (f64.const 65535.0) (local.get $v))))
          (i32.store16
            (i32.add (i32.const 1600) (i32.shl (local.get $i) (i32.const 1)))
            (i32.trunc_f64_s (local.get $v))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  ;; Computes static suitability matrix for a batch of cells x species:
  ;; cellTempC[cell], cellWetQ16[cell], cellLandQ16[cell] -> outSuitQ16[cell * spCount + sp].
  (func (export "fillSuitabilityBatch") (param $cellCount i32) (param $spCount i32)
    (local $cell i32)
    (local $sp i32)
    (local $spOff i32)
    (local $tempC f64)
    (local $wetQ16 f64)
    (local $land f64)
    (local $dt f64)
    (local $tempFit f64)
    (local $wetDiff f64)
    (local $wetFit f64)
    (local $hab i32)
    (local $habFit f64)
    (local $val f64)
    (local $outIdx i32)

    (local.set $outIdx (i32.const 0))
    (local.set $cell (i32.const 0))
    (loop $LCell
      (if (i32.lt_s (local.get $cell) (local.get $cellCount))
        (then
          (local.set $tempC (f64.load (i32.add (i32.const 4096) (i32.shl (local.get $cell) (i32.const 3)))))
          (local.set $wetQ16 (f64.load (i32.add (i32.const 8192) (i32.shl (local.get $cell) (i32.const 3)))))
          (local.set $land
            (f64.div
              (f64.load (i32.add (i32.const 12288) (i32.shl (local.get $cell) (i32.const 3))))
              (f64.const 65535.0)
            )
          )

          (local.set $sp (i32.const 0))
          (loop $LSp
            (if (i32.lt_s (local.get $sp) (local.get $spCount))
              (then
                (local.set $spOff (i32.shl (local.get $sp) (i32.const 3)))
                (local.set $dt (f64.abs (f64.sub (local.get $tempC) (f64.load (local.get $spOff)))))
                (local.set $tempFit
                  (f64.max
                    (f64.const 0.05)
                    (f64.min
                      (f64.const 1.0)
                      (f64.sub
                        (f64.const 1.0)
                        (f64.div (local.get $dt) (f64.load (i32.add (i32.const 256) (local.get $spOff))))
                      )
                    )
                  )
                )

                (local.set $wetDiff
                  (f64.div
                    (f64.abs (f64.sub (local.get $wetQ16) (f64.load (i32.add (i32.const 512) (local.get $spOff)))))
                    (f64.const 65536.0)
                  )
                )
                (local.set $wetFit
                  (f64.max
                    (f64.const 0.15)
                    (f64.min
                      (f64.const 1.0)
                      (f64.sub (f64.const 1.0) (f64.mul (local.get $wetDiff) (f64.const 0.9)))
                    )
                  )
                )

                (local.set $hab (i32.load8_u (i32.add (i32.const 768) (local.get $sp))))
                (if (i32.eq (local.get $hab) (i32.const 1))
                  (then (local.set $habFit (f64.sub (f64.const 1.0) (local.get $land))))
                  (else
                    (if (i32.eq (local.get $hab) (i32.const 2))
                      (then (local.set $habFit (f64.add (f64.const 0.45) (f64.mul (f64.const 0.55) (local.get $land)))))
                      (else (local.set $habFit (local.get $land)))
                    )
                  )
                )

                (local.set $val
                  (call $jsRound
                    (f64.mul
                      (f64.mul (f64.mul (local.get $tempFit) (local.get $wetFit)) (local.get $habFit))
                      (f64.const 65535.0)
                    )
                  )
                )
                (local.set $val (f64.max (f64.const 0.0) (f64.min (f64.const 65535.0) (local.get $val))))
                (i32.store16
                  (i32.add (i32.const 16384) (i32.shl (local.get $outIdx) (i32.const 1)))
                  (i32.trunc_f64_s (local.get $val))
                )
                (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
                (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
                (br $LSp)
              )
            )
          )

          (local.set $cell (i32.add (local.get $cell) (i32.const 1)))
          (br $LCell)
        )
      )
    )
  )

  ;; Exact strided u16 sum over [basePtr + (cell * spCount + spSlot) * 2] returning i64.
  (func (export "sumSpeciesMassStrided")
    (param $basePtr i32) (param $cellCount i32) (param $spCount i32) (param $spSlot i32)
    (result i64)
    (local $ptr i32)
    (local $stride i32)
    (local $end i32)
    (local $acc i64)
    (local.set $stride (i32.shl (local.get $spCount) (i32.const 1)))
    (local.set $ptr (i32.add (local.get $basePtr) (i32.shl (local.get $spSlot) (i32.const 1))))
    (local.set $end (i32.add (local.get $ptr) (i32.mul (local.get $cellCount) (local.get $stride))))
    (local.set $acc (i64.const 0))
    (loop $L
      (if (i32.lt_u (local.get $ptr) (local.get $end))
        (then
          (local.set $acc (i64.add (local.get $acc) (i64.load16_u (local.get $ptr))))
          (local.set $ptr (i32.add (local.get $ptr) (local.get $stride)))
          (br $L)
        )
      )
    )
    (local.get $acc)
  )

  ;; Bit-exact seasonal forcing kernel matching `evalSeasonForcing` in `season.ts`.
  ;; Writes i32 results to bytes [1280, 1284, 1288, 1292].
  (func (export "evalSeasonForcing")
    (param $cleanStep f64)
    (param $safeStepS f64)
    (param $period f64)
    (param $phaseOff i32)
    (param $tempAmp f64)
    (param $wetAmp f64)
    (param $insAmp f64)
    (local $rawTurns f64)
    (local $frac f64)
    (local $phaseQ16 i32)
    (local $x f64)
    (local $s f64)
    (local $c f64)
    (local $ix i64)
    (local $n f64)
    (local $ni i32)
    (local $r f64)
    (local $w f64)
    (local $y0 f64)
    (local $y1 f64)
    (local $t f64)
    (local $j i64)
    (local $i i64)
    (local $wetWave f64)

    (local.set $rawTurns (f64.div (f64.mul (local.get $cleanStep) (local.get $safeStepS)) (local.get $period)))
    ;; If !Number.isFinite(rawTurns), frac = 0 (detect via rawTurns - rawTurns != 0).
    (if (f64.ne (f64.sub (local.get $rawTurns) (local.get $rawTurns)) (f64.const 0.0))
      (then (local.set $frac (f64.const 0.0)))
      (else (local.set $frac (f64.sub (local.get $rawTurns) (f64.floor (local.get $rawTurns)))))
    )
    (local.set $phaseQ16
      (i32.and
        (i32.add
          (i32.trunc_f64_s (call $jsRound (f64.mul (local.get $frac) (f64.const 65536.0))))
          (local.get $phaseOff)
        )
        (i32.const 65535)
      )
    )
    ;; angle in [0, 2*pi)
    (local.set $x
      (f64.mul
        (f64.div (f64.convert_i32_s (local.get $phaseQ16)) (f64.const 65536.0))
        (f64.const 6.283185307179586)
      )
    )

    ;; Evaluate exact fdlibm (s, c) for x in [0, 2*pi).
    (if (f64.le (local.get $x) (f64.const 0.7853981633974483))
      (then
        (if (i32.lt_s (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32))) (i32.const 0x3e500000))
          (then
            (local.set $s (local.get $x))
          )
          (else
            (local.set $s (call $kernelSin (local.get $x) (f64.const 0.0) (i32.const 0)))
          )
        )
        (if (i32.lt_s (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32))) (i32.const 0x3e46a09e))
          (then
            (local.set $c (f64.const 1.0))
          )
          (else
            (local.set $c (call $kernelCos (local.get $x) (f64.const 0.0)))
          )
        )
      )
      (else
        ;; Cody-Waite 3-round reduction matching rempio2.ts `medium()` bit-for-bit for |x| < 2*pi.
        (local.set $ix (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
        (local.set $n (call $jsRound (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
        (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963267341256))))
        (local.set $w (f64.mul (local.get $n) (f64.const 6.077100506506192e-11)))
        (local.set $j (i64.shr_u (local.get $ix) (i64.const 20)))
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i
          (i64.sub
            (local.get $j)
            (i64.and (i64.shr_u (i64.reinterpret_f64 (local.get $y0)) (i64.const 52)) (i64.const 0x7ff))
          )
        )
        (if (i64.gt_s (local.get $i) (i64.const 16))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $n) (f64.const 6.07710050359346e-11)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w
              (f64.sub
                (f64.mul (local.get $n) (f64.const 2.912732056093356e-20))
                (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))
              )
            )
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
            (local.set $i
              (i64.sub
                (local.get $j)
                (i64.and (i64.shr_u (i64.reinterpret_f64 (local.get $y0)) (i64.const 52)) (i64.const 0x7ff))
              )
            )
            (if (i64.gt_s (local.get $i) (i64.const 49))
              (then
                (local.set $t (local.get $r))
                (local.set $w (f64.mul (local.get $n) (f64.const 2.9127320548227e-20)))
                (local.set $r (f64.sub (local.get $t) (local.get $w)))
                (local.set $w
                  (f64.sub
                    (f64.mul (local.get $n) (f64.const 1.2706558760139879e-29))
                    (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))
                  )
                )
                (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
              )
            )
          )
        )
        (local.set $y1 (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
        (local.set $ni (i32.and (i32.trunc_f64_s (local.get $n)) (i32.const 3)))

        (if (i32.eq (local.get $ni) (i32.const 0))
          (then
            (local.set $s (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1)))
            (local.set $c (call $kernelCos (local.get $y0) (local.get $y1)))
          )
          (else
            (if (i32.eq (local.get $ni) (i32.const 1))
              (then
                (local.set $s (call $kernelCos (local.get $y0) (local.get $y1)))
                (local.set $c (f64.neg (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1))))
              )
              (else
                (if (i32.eq (local.get $ni) (i32.const 2))
                  (then
                    (local.set $s (f64.neg (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1))))
                    (local.set $c (f64.neg (call $kernelCos (local.get $y0) (local.get $y1))))
                  )
                  (else
                    (local.set $s (f64.neg (call $kernelCos (local.get $y0) (local.get $y1))))
                    (local.set $c (call $kernelSin (local.get $y0) (local.get $y1) (i32.const 1)))
                  )
                )
              )
            )
          )
        )
      )
    )

    ;; wetWave = 0.75 * s - 0.66 * c
    (local.set $wetWave
      (f64.sub
        (f64.mul (f64.const 0.75) (local.get $s))
        (f64.mul (f64.const 0.66) (local.get $c))
      )
    )

    ;; Store [phaseQ16, tempDeltaC, wetnessScaleQ16, growthScaleQ16] at 1280..1292
    (i32.store (i32.const 1280) (local.get $phaseQ16))
    (i32.store
      (i32.const 1284)
      (i32.trunc_f64_s (call $jsRound (f64.mul (f64.mul (local.get $tempAmp) (local.get $s)) (f64.const 10.0))))
    )
    (i32.store
      (i32.const 1288)
      (i32.trunc_f64_s
        (f64.max
          (f64.const 16384.0)
          (f64.min
            (f64.const 114688.0)
            (call $jsRound (f64.add (f64.const 65536.0) (f64.mul (local.get $wetAmp) (local.get $wetWave))))
          )
        )
      )
    )
    (i32.store
      (i32.const 1292)
      (i32.trunc_f64_s
        (f64.max
          (f64.const 16384.0)
          (f64.min
            (f64.const 114688.0)
            (call $jsRound (f64.add (f64.const 65536.0) (f64.mul (local.get $insAmp) (local.get $s))))
          )
        )
      )
    )
  )
)

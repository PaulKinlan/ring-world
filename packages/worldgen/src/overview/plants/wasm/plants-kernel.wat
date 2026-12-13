;; Hand-written WAT kernel for synchronous overview plant-cover strip & albedo blending
;; (issue #1415). Strictly <= 4,096 bytes with zero external imports so
;; `new WebAssembly.Module` compiles synchronously on browser main threads,
;; Web Workers, and Node.
;;
;; Linear memory header [0, 2048):
;;   0..63    : activeSlots (u16[32])
;;   64..319  : activeGain  (f64[32])
;;   320..575 : activeWR    (f64[32])
;;   576..831 : activeWG    (f64[32])
;;   832..1087: activeWB    (f64[32])
(module
  (memory (export "mem") 12 4096)

  ;; Accumulates `[totalWeight, sumR, sumG, sumB]` for one ecology row `r` across `cols`.
  (func (export "fillStripRow")
    (param $curPtr i32)
    (param $cols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $r i32)
    (param $activeCount i32)
    (param $dstPtr i32)

    (local $c i32)
    (local $a i32)
    (local $cellBaseBytes i32)
    (local $colStrideBytes i32)
    (local $q i32)
    (local $d f64)
    (local $wSum f64)
    (local $rSum f64)
    (local $gSum f64)
    (local $bSum f64)
    (local $dstOff i32)

    (local.set $colStrideBytes (i32.shl (i32.mul (local.get $rows) (local.get $spCount)) (i32.const 1)))
    (local.set $cellBaseBytes
      (i32.add
        (local.get $curPtr)
        (i32.shl (i32.mul (local.get $r) (local.get $spCount)) (i32.const 1))
      )
    )
    (local.set $dstOff (local.get $dstPtr))
    (local.set $c (i32.const 0))
    (loop $cLoop
      (if (i32.lt_s (local.get $c) (local.get $cols))
        (then
          (local.set $wSum (f64.const 0))
          (local.set $rSum (f64.const 0))
          (local.set $gSum (f64.const 0))
          (local.set $bSum (f64.const 0))
          (local.set $a (i32.const 0))
          (loop $aLoop
            (if (i32.lt_s (local.get $a) (local.get $activeCount))
              (then
                (local.set $q
                  (i32.load16_u
                    (i32.add
                      (local.get $cellBaseBytes)
                      (i32.shl (i32.load16_u (i32.shl (local.get $a) (i32.const 1))) (i32.const 1))
                    )
                  )
                )
                (if (local.get $q)
                  (then
                    (local.set $d (f64.mul (f64.convert_i32_u (local.get $q)) (f64.const 0.0000152590218966964217585)))
                    (local.set $wSum (f64.add (local.get $wSum) (f64.mul (local.get $d) (f64.load (i32.add (i32.const 64) (i32.shl (local.get $a) (i32.const 3)))))))
                    (local.set $rSum (f64.add (local.get $rSum) (f64.mul (local.get $d) (f64.load (i32.add (i32.const 320) (i32.shl (local.get $a) (i32.const 3)))))))
                    (local.set $gSum (f64.add (local.get $gSum) (f64.mul (local.get $d) (f64.load (i32.add (i32.const 576) (i32.shl (local.get $a) (i32.const 3)))))))
                    (local.set $bSum (f64.add (local.get $bSum) (f64.mul (local.get $d) (f64.load (i32.add (i32.const 832) (i32.shl (local.get $a) (i32.const 3)))))))
                  )
                )
                (local.set $a (i32.add (local.get $a) (i32.const 1)))
                (br $aLoop)
              )
            )
          )
          (f64.store (local.get $dstOff) (local.get $wSum))
          (f64.store (i32.add (local.get $dstOff) (i32.const 8)) (local.get $rSum))
          (f64.store (i32.add (local.get $dstOff) (i32.const 16)) (local.get $gSum))
          (f64.store (i32.add (local.get $dstOff) (i32.const 24)) (local.get $bSum))
          (local.set $cellBaseBytes (i32.add (local.get $cellBaseBytes) (local.get $colStrideBytes)))
          (local.set $dstOff (i32.add (local.get $dstOff) (i32.const 32)))
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br $cLoop)
        )
      )
    )
  )

  ;; Vertically blends two ecology row strips (`bufAPtr`, `bufBPtr` -> `outPtr`, length `len4` f64s).
  (func (export "blendRowStrip")
    (param $bufAPtr i32)
    (param $bufBPtr i32)
    (param $outPtr i32)
    (param $len4 i32)
    (param $ty f64)
    (local $k i32)
    (local $off i32)
    (local $oneMinusTy f64)

    (local.set $oneMinusTy (f64.sub (f64.const 1) (local.get $ty)))
    (local.set $k (i32.const 0))
    (loop $kLoop
      (if (i32.lt_s (local.get $k) (local.get $len4))
        (then
          (local.set $off (i32.shl (local.get $k) (i32.const 3)))
          (f64.store
            (i32.add (local.get $outPtr) (local.get $off))
            (f64.add
              (f64.mul (f64.load (i32.add (local.get $bufAPtr) (local.get $off))) (local.get $oneMinusTy))
              (f64.mul (f64.load (i32.add (local.get $bufBPtr) (local.get $off))) (local.get $ty))
            )
          )
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $kLoop)
        )
      )
    )
  )

  ;; Shades and blends one full overview row [0, width) into `targetAlbedoPtr` with zero internal calls.
  ;; Uses 32-bit little-endian RGBA load/store (0xAABBGGRR) matching JS Uint8Array layout bit-for-bit.
  ;; Returns 1 if any byte in `targetAlbedoPtr` changed, else 0.
  (func (export "applyPlantsRow")
    (param $stripPtr i32)
    (param $cols i32)
    (param $baseHeightsPtr i32)
    (param $baseAlbedoPtr i32)
    (param $targetAlbedoPtr i32)
    (param $width i32)
    (param $waterLevelM f64)
    (param $maxBlend f64)
    (param $halfSat f64)
    (result i32)

    (local $x i32)
    (local $o i32)
    (local $rgba i32)
    (local $bR i32)
    (local $bG i32)
    (local $bB i32)
    (local $bA i32)
    (local $nRgba i32)
    (local $changed i32)

    (local $widthF f64)
    (local $colsF f64)
    (local $oneMinusShoreMin f64)

    (local $h f64)
    (local $haw f64)
    (local $t f64)
    (local $altFactor f64)
    (local $fx f64)
    (local $c0Raw i32)
    (local $tx f64)
    (local $oneMinusTx f64)
    (local $c0 i32)
    (local $c1 i32)
    (local $p0 i32)
    (local $p1 i32)
    (local $totalWeight f64)
    (local $shoreFactor f64)
    (local $effBio f64)
    (local $rawCov f64)
    (local $cov f64)
    (local $oneMinusCov f64)
    (local $covLtHalf i32)
    (local $invWeight f64)
    (local $c f64)
    (local $a f64)
    (local $d f64)
    (local $v f64)
    (local $f f64)
    (local $nR i32)
    (local $nG i32)
    (local $nB i32)

    (local.set $changed (i32.const 0))
    (local.set $widthF (f64.convert_i32_s (local.get $width)))
    (local.set $colsF (f64.convert_i32_s (local.get $cols)))
    (local.set $oneMinusShoreMin (f64.sub (f64.const 1) (f64.const 0.55)))

    (local.set $x (i32.const 0))
    (loop $xLoop
      (if (i32.lt_s (local.get $x) (local.get $width))
        (then
          (local.set $o (i32.shl (local.get $x) (i32.const 2)))
          (local.set $rgba (i32.load (i32.add (local.get $baseAlbedoPtr) (local.get $o))))
          (local.set $bA (i32.shr_u (local.get $rgba) (i32.const 24)))
          (local.set $nRgba (local.get $rgba))

          (block $writeTexel
            (br_if $writeTexel (i32.eq (local.get $bA) (i32.const 255)))
            (local.set $h (f64.promote_f32 (f32.load (i32.add (local.get $baseHeightsPtr) (local.get $o)))))
            (br_if $writeTexel (i32.eqz (f64.gt (local.get $h) (local.get $waterLevelM))))

            (local.set $haw (f64.sub (local.get $h) (local.get $waterLevelM)))
            (local.set $altFactor
              (if (result f64) (f64.gt (local.get $haw) (f64.const 1400))
                (then
                  (if (result f64) (f64.ge (local.get $haw) (f64.const 2100))
                    (then (f64.const 0))
                    (else
                      (local.set $t (f64.div (f64.sub (local.get $haw) (f64.const 1400)) (f64.const 700)))
                      (if (f64.lt (local.get $t) (f64.const 0))
                        (then (local.set $t (f64.const 0)))
                        (else
                          (if (f64.gt (local.get $t) (f64.const 1))
                            (then (local.set $t (f64.const 1)))
                          )
                        )
                      )
                      (f64.sub
                        (f64.const 1)
                        (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
                      )
                    )
                  )
                )
                (else (f64.const 1))
              )
            )
            (br_if $writeTexel (f64.le (local.get $altFactor) (f64.const 0)))

            (local.set $fx
              (f64.sub
                (f64.mul
                  (f64.div (f64.add (f64.convert_i32_s (local.get $x)) (f64.const 0.5)) (local.get $widthF))
                  (local.get $colsF)
                )
                (f64.const 0.5)
              )
            )
            (local.set $c0Raw
              (if (result i32) (f64.lt (local.get $fx) (f64.const 0))
                (then (i32.const -1))
                (else (i32.trunc_f64_s (local.get $fx)))
              )
            )
            (local.set $tx (f64.sub (local.get $fx) (f64.convert_i32_s (local.get $c0Raw))))
            (local.set $oneMinusTx (f64.sub (f64.const 1) (local.get $tx)))
            (local.set $c0
              (if (result i32) (i32.lt_s (local.get $c0Raw) (i32.const 0))
                (then (i32.sub (local.get $cols) (i32.const 1)))
                (else (local.get $c0Raw))
              )
            )
            (local.set $c1
              (if (result i32) (i32.eq (i32.add (local.get $c0) (i32.const 1)) (local.get $cols))
                (then (i32.const 0))
                (else (i32.add (local.get $c0) (i32.const 1)))
              )
            )
            (local.set $p0 (i32.add (local.get $stripPtr) (i32.shl (local.get $c0) (i32.const 5))))
            (local.set $p1 (i32.add (local.get $stripPtr) (i32.shl (local.get $c1) (i32.const 5))))

            (local.set $totalWeight
              (f64.add
                (f64.mul (f64.load (local.get $p0)) (local.get $oneMinusTx))
                (f64.mul (f64.load (local.get $p1)) (local.get $tx))
              )
            )
            (br_if $writeTexel (f64.le (local.get $totalWeight) (f64.const 0)))

            (local.set $shoreFactor
              (if (result f64) (f64.ge (local.get $haw) (f64.const 6))
                (then (f64.const 1))
                (else
                  (local.set $t (f64.div (local.get $haw) (f64.const 6)))
                  (if (f64.lt (local.get $t) (f64.const 0))
                    (then (local.set $t (f64.const 0)))
                    (else
                      (if (f64.gt (local.get $t) (f64.const 1))
                        (then (local.set $t (f64.const 1)))
                      )
                    )
                  )
                  (f64.add
                    (f64.const 0.55)
                    (f64.mul
                      (local.get $oneMinusShoreMin)
                      (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
                    )
                  )
                )
              )
            )
            (local.set $effBio (f64.mul (f64.mul (local.get $totalWeight) (local.get $altFactor)) (local.get $shoreFactor)))
            (local.set $rawCov
              (f64.mul
                (local.get $maxBlend)
                (f64.div (local.get $effBio) (f64.add (local.get $effBio) (local.get $halfSat)))
              )
            )
            (local.set $cov
              (if (result f64) (f64.lt (local.get $rawCov) (f64.const 0))
                (then (f64.const 0))
                (else (f64.min (local.get $rawCov) (local.get $maxBlend)))
              )
            )
            (br_if $writeTexel (f64.le (local.get $cov) (f64.const 0)))

            (local.set $invWeight (f64.div (f64.const 1) (local.get $totalWeight)))
            (local.set $covLtHalf (f64.lt (local.get $cov) (f64.const 0.5)))
            (local.set $oneMinusCov (f64.sub (f64.const 1) (local.get $cov)))

            ;; R
            (local.set $bR (i32.and (local.get $rgba) (i32.const 255)))
            (local.set $c
              (f64.mul
                (f64.add
                  (f64.mul (f64.load (i32.add (local.get $p0) (i32.const 8))) (local.get $oneMinusTx))
                  (f64.mul (f64.load (i32.add (local.get $p1) (i32.const 8))) (local.get $tx))
                )
                (local.get $invWeight)
              )
            )
            (local.set $c (if (result f64) (f64.lt (local.get $c) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $c) (f64.const 1)))))
            (local.set $a (f64.mul (f64.convert_i32_s (local.get $bR)) (f64.const 0.00392156862745098033773)))
            (local.set $d (f64.sub (local.get $c) (local.get $a)))
            (local.set $v (if (result f64) (local.get $covLtHalf) (then (f64.add (local.get $a) (f64.mul (local.get $d) (local.get $cov)))) (else (f64.sub (local.get $c) (f64.mul (local.get $d) (local.get $oneMinusCov))))))
            (local.set $v (if (result f64) (f64.lt (local.get $v) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $v) (f64.const 1)))))
            (local.set $v (f64.mul (local.get $v) (f64.const 255)))
            (local.set $f (f64.floor (local.get $v)))
            (local.set $nR (if (result i32) (f64.ge (f64.sub (local.get $v) (local.get $f)) (f64.const 0.5)) (then (i32.trunc_f64_s (f64.add (local.get $f) (f64.const 1)))) (else (i32.trunc_f64_s (local.get $f)))))

            ;; G
            (local.set $bG (i32.and (i32.shr_u (local.get $rgba) (i32.const 8)) (i32.const 255)))
            (local.set $c
              (f64.mul
                (f64.add
                  (f64.mul (f64.load (i32.add (local.get $p0) (i32.const 16))) (local.get $oneMinusTx))
                  (f64.mul (f64.load (i32.add (local.get $p1) (i32.const 16))) (local.get $tx))
                )
                (local.get $invWeight)
              )
            )
            (local.set $c (if (result f64) (f64.lt (local.get $c) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $c) (f64.const 1)))))
            (local.set $a (f64.mul (f64.convert_i32_s (local.get $bG)) (f64.const 0.00392156862745098033773)))
            (local.set $d (f64.sub (local.get $c) (local.get $a)))
            (local.set $v (if (result f64) (local.get $covLtHalf) (then (f64.add (local.get $a) (f64.mul (local.get $d) (local.get $cov)))) (else (f64.sub (local.get $c) (f64.mul (local.get $d) (local.get $oneMinusCov))))))
            (local.set $v (if (result f64) (f64.lt (local.get $v) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $v) (f64.const 1)))))
            (local.set $v (f64.mul (local.get $v) (f64.const 255)))
            (local.set $f (f64.floor (local.get $v)))
            (local.set $nG (if (result i32) (f64.ge (f64.sub (local.get $v) (local.get $f)) (f64.const 0.5)) (then (i32.trunc_f64_s (f64.add (local.get $f) (f64.const 1)))) (else (i32.trunc_f64_s (local.get $f)))))

            ;; B
            (local.set $bB (i32.and (i32.shr_u (local.get $rgba) (i32.const 16)) (i32.const 255)))
            (local.set $c
              (f64.mul
                (f64.add
                  (f64.mul (f64.load (i32.add (local.get $p0) (i32.const 24))) (local.get $oneMinusTx))
                  (f64.mul (f64.load (i32.add (local.get $p1) (i32.const 24))) (local.get $tx))
                )
                (local.get $invWeight)
              )
            )
            (local.set $c (if (result f64) (f64.lt (local.get $c) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $c) (f64.const 1)))))
            (local.set $a (f64.mul (f64.convert_i32_s (local.get $bB)) (f64.const 0.00392156862745098033773)))
            (local.set $d (f64.sub (local.get $c) (local.get $a)))
            (local.set $v (if (result f64) (local.get $covLtHalf) (then (f64.add (local.get $a) (f64.mul (local.get $d) (local.get $cov)))) (else (f64.sub (local.get $c) (f64.mul (local.get $d) (local.get $oneMinusCov))))))
            (local.set $v (if (result f64) (f64.lt (local.get $v) (f64.const 0)) (then (f64.const 0)) (else (f64.min (local.get $v) (f64.const 1)))))
            (local.set $v (f64.mul (local.get $v) (f64.const 255)))
            (local.set $f (f64.floor (local.get $v)))
            (local.set $nB (if (result i32) (f64.ge (f64.sub (local.get $v) (local.get $f)) (f64.const 0.5)) (then (i32.trunc_f64_s (f64.add (local.get $f) (f64.const 1)))) (else (i32.trunc_f64_s (local.get $f)))))

            (local.set $nRgba
              (i32.or
                (i32.or (local.get $nR) (i32.shl (local.get $nG) (i32.const 8)))
                (i32.or (i32.shl (local.get $nB) (i32.const 16)) (i32.shl (local.get $bA) (i32.const 24)))
              )
            )
          )

          (if (i32.ne (i32.load (i32.add (local.get $targetAlbedoPtr) (local.get $o))) (local.get $nRgba))
            (then
              (i32.store (i32.add (local.get $targetAlbedoPtr) (local.get $o)) (local.get $nRgba))
              (local.set $changed (i32.const 1))
            )
          )

          (local.set $x (i32.add (local.get $x) (i32.const 1)))
          (br $xLoop)
        )
      )
    )
    (local.get $changed)
  )
)

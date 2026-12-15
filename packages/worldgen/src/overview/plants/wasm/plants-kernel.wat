;; Hand-written Fixed-Width SIMD WAT kernel for synchronous overview plant-cover strip & albedo
;; blending (issues #1415, #6707). Strictly <= 4,096 bytes, zero external imports, zero Relaxed SIMD.
;;
;; Linear memory header [0, 1280):
;;   0..127    : activeSlotBytes (u32[32], pre-shifted activeSlots[a] << 1)
;;   128..1151 : activeVecs (32 x 32 B, 16B-aligned):
;;                 +0..15  = [activeGain[a], activeWR[a]] (f64x2)
;;                 +16..31 = [activeWG[a],   activeWB[a]] (f64x2)
(module
  ;; 2 initial pages (128 KiB), max 256 pages (16 MiB) — down from (12 4096).
  (memory (export "mem") 2 256)

  ;; Accumulates `[totalWeight, sumR, sumG, sumB]` for one ecology row `r` across `cols`
  ;; using 2 x f64x2 Fixed-Width SIMD (0-ULP bit-exact with scalar order).
  (func (export "fillStripRow")
    (param $curPtr i32)
    (param $cols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $r i32)
    (param $activeCount i32)
    (param $dstPtr i32)

    (local $c i32)
    (local $aSlotPtr i32)
    (local $aSlotEnd i32)
    (local $aVecPtr i32)
    (local $cellBaseBytes i32)
    (local $colStrideBytes i32)
    (local $q i32)
    (local $vD v128)
    (local $vWR v128)
    (local $vGB v128)
    (local $vZero v128)
    (local $dstOff i32)

    (local.set $colStrideBytes (i32.shl (i32.mul (local.get $rows) (local.get $spCount)) (i32.const 1)))
    (local.set $cellBaseBytes
      (i32.add
        (local.get $curPtr)
        (i32.shl (i32.mul (local.get $r) (local.get $spCount)) (i32.const 1))
      )
    )
    (local.set $aSlotEnd (i32.shl (local.get $activeCount) (i32.const 2)))
    (local.set $dstOff (local.get $dstPtr))
    (local.set $vZero (v128.const f64x2 0.0 0.0))
    (local.set $c (i32.const 0))
    (if (i32.gt_s (local.get $cols) (i32.const 0))
      (then
        (loop $cLoop
          (local.set $vWR (local.get $vZero))
          (local.set $vGB (local.get $vZero))
          (local.set $aSlotPtr (i32.const 0))
          (local.set $aVecPtr (i32.const 128))
          (if (i32.gt_s (local.get $aSlotEnd) (i32.const 0))
            (then
              (loop $aLoop
                (local.set $q
                  (i32.load16_u
                    (i32.add (local.get $cellBaseBytes) (i32.load (local.get $aSlotPtr)))
                  )
                )
                (if (local.get $q)
                  (then
                    (local.set $vD
                      (f64x2.splat
                        (f64.mul (f64.convert_i32_u (local.get $q)) (f64.const 0.0000152590218966964217585))
                      )
                    )
                    (local.set $vWR
                      (f64x2.add (local.get $vWR) (f64x2.mul (local.get $vD) (v128.load (local.get $aVecPtr))))
                    )
                    (local.set $vGB
                      (f64x2.add (local.get $vGB) (f64x2.mul (local.get $vD) (v128.load offset=16 (local.get $aVecPtr))))
                    )
                  )
                )
                (local.set $aSlotPtr (i32.add (local.get $aSlotPtr) (i32.const 4)))
                (local.set $aVecPtr (i32.add (local.get $aVecPtr) (i32.const 32)))
                (br_if $aLoop (i32.lt_s (local.get $aSlotPtr) (local.get $aSlotEnd)))
              )
            )
          )
          (v128.store (local.get $dstOff) (local.get $vWR))
          (v128.store offset=16 (local.get $dstOff) (local.get $vGB))
          (local.set $cellBaseBytes (i32.add (local.get $cellBaseBytes) (local.get $colStrideBytes)))
          (local.set $dstOff (i32.add (local.get $dstOff) (i32.const 32)))
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br_if $cLoop (i32.lt_s (local.get $c) (local.get $cols)))
        )
      )
    )
  )

  ;; Vertically blends two ecology row strips (`bufAPtr`, `bufBPtr` -> `outPtr`, length `len4` f64s)
  ;; using 2 x f64x2 SIMD (4 f64s = 1 full column per iteration, 0-ULP bit-exact).
  (func (export "blendRowStrip")
    (param $bufAPtr i32)
    (param $bufBPtr i32)
    (param $outPtr i32)
    (param $len4 i32)
    (param $ty f64)
    (local $rem i32)
    (local $oneMinusTy f64)
    (local $v1mTy v128)
    (local $vTy v128)

    (local.set $oneMinusTy (f64.sub (f64.const 1) (local.get $ty)))
    (local.set $v1mTy (f64x2.splat (local.get $oneMinusTy)))
    (local.set $vTy (f64x2.splat (local.get $ty)))
    (local.set $rem (local.get $len4))

    (if (i32.ge_s (local.get $rem) (i32.const 4))
      (then
        (loop $vLoop
          (v128.store (local.get $outPtr)
            (f64x2.add
              (f64x2.mul (v128.load (local.get $bufAPtr)) (local.get $v1mTy))
              (f64x2.mul (v128.load (local.get $bufBPtr)) (local.get $vTy))
            )
          )
          (v128.store offset=16 (local.get $outPtr)
            (f64x2.add
              (f64x2.mul (v128.load offset=16 (local.get $bufAPtr)) (local.get $v1mTy))
              (f64x2.mul (v128.load offset=16 (local.get $bufBPtr)) (local.get $vTy))
            )
          )
          (local.set $bufAPtr (i32.add (local.get $bufAPtr) (i32.const 32)))
          (local.set $bufBPtr (i32.add (local.get $bufBPtr) (i32.const 32)))
          (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 32)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 4)))
          (br_if $vLoop (i32.ge_s (local.get $rem) (i32.const 4)))
        )
      )
    )
    (if (i32.gt_s (local.get $rem) (i32.const 0))
      (then
        (loop $sLoop
          (f64.store (local.get $outPtr)
            (f64.add
              (f64.mul (f64.load (local.get $bufAPtr)) (local.get $oneMinusTy))
              (f64.mul (f64.load (local.get $bufBPtr)) (local.get $ty))
            )
          )
          (local.set $bufAPtr (i32.add (local.get $bufAPtr) (i32.const 8)))
          (local.set $bufBPtr (i32.add (local.get $bufBPtr) (i32.const 8)))
          (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 8)))
          (local.set $rem (i32.sub (local.get $rem) (i32.const 1)))
          (br_if $sLoop (i32.gt_s (local.get $rem) (i32.const 0)))
        )
      )
    )
  )

  ;; Precomputes row-invariant horizontal interpolation LUT once per `(width, cols)`:
  ;;   colP0[x] = c0 << 5 (byte offset into stripPtr)
  ;;   colP1[x] = c1 << 5 (byte offset into stripPtr)
  ;;   colTx[x] = tx (f64 in [0, 1))
  (func (export "buildColLut")
    (param $width i32)
    (param $cols i32)
    (param $colP0Ptr i32)
    (param $colP1Ptr i32)
    (param $colTxPtr i32)

    (local $x i32)
    (local $colsM1 i32)
    (local $c0 i32)
    (local $c1 i32)
    (local $widthF f64)
    (local $colsF f64)
    (local $fx f64)
    (local $fl f64)
    (local $vX v128)
    (local $vStep2 v128)
    (local $vHalf v128)
    (local $vWidth v128)
    (local $vCols v128)
    (local $vFx v128)
    (local $vFl v128)
    (local $vC0Raw v128)

    (local.set $colsM1 (i32.sub (local.get $cols) (i32.const 1)))
    (local.set $widthF (f64.convert_i32_s (local.get $width)))
    (local.set $colsF (f64.convert_i32_s (local.get $cols)))
    (local.set $vX (v128.const f64x2 0.5 1.5))
    (local.set $vStep2 (v128.const f64x2 2.0 2.0))
    (local.set $vHalf (v128.const f64x2 0.5 0.5))
    (local.set $vWidth (f64x2.splat (local.get $widthF)))
    (local.set $vCols (f64x2.splat (local.get $colsF)))

    (local.set $x (i32.const 0))
    (if (i32.ge_s (local.get $width) (i32.const 2))
      (then
        (loop $vLoop
          (local.set $vFx
            (f64x2.sub
              (f64x2.mul (f64x2.div (local.get $vX) (local.get $vWidth)) (local.get $vCols))
              (local.get $vHalf)
            )
          )
          (local.set $vFl (f64x2.floor (local.get $vFx)))
          (v128.store (local.get $colTxPtr) (f64x2.sub (local.get $vFx) (local.get $vFl)))
          (local.set $vC0Raw (i32x4.trunc_sat_f64x2_s_zero (local.get $vFl)))

          ;; Lane 0
          (local.set $c0 (i32x4.extract_lane 0 (local.get $vC0Raw)))
          (if (i32.lt_s (local.get $c0) (i32.const 0)) (then (local.set $c0 (local.get $colsM1))))
          (local.set $c1 (i32.add (local.get $c0) (i32.const 1)))
          (if (i32.eq (local.get $c1) (local.get $cols)) (then (local.set $c1 (i32.const 0))))
          (i32.store (local.get $colP0Ptr) (i32.shl (local.get $c0) (i32.const 5)))
          (i32.store (local.get $colP1Ptr) (i32.shl (local.get $c1) (i32.const 5)))

          ;; Lane 1
          (local.set $c0 (i32x4.extract_lane 1 (local.get $vC0Raw)))
          (if (i32.lt_s (local.get $c0) (i32.const 0)) (then (local.set $c0 (local.get $colsM1))))
          (local.set $c1 (i32.add (local.get $c0) (i32.const 1)))
          (if (i32.eq (local.get $c1) (local.get $cols)) (then (local.set $c1 (i32.const 0))))
          (i32.store offset=4 (local.get $colP0Ptr) (i32.shl (local.get $c0) (i32.const 5)))
          (i32.store offset=4 (local.get $colP1Ptr) (i32.shl (local.get $c1) (i32.const 5)))

          (local.set $vX (f64x2.add (local.get $vX) (local.get $vStep2)))
          (local.set $colP0Ptr (i32.add (local.get $colP0Ptr) (i32.const 8)))
          (local.set $colP1Ptr (i32.add (local.get $colP1Ptr) (i32.const 8)))
          (local.set $colTxPtr (i32.add (local.get $colTxPtr) (i32.const 16)))
          (local.set $x (i32.add (local.get $x) (i32.const 2)))
          (br_if $vLoop (i32.le_s (i32.add (local.get $x) (i32.const 2)) (local.get $width)))
        )
      )
    )

    ;; Odd-width scalar tail (0 or 1 column).
    (if (i32.lt_s (local.get $x) (local.get $width))
      (then
        (local.set $fx
          (f64.sub
            (f64.mul
              (f64.div (f64.add (f64.convert_i32_s (local.get $x)) (f64.const 0.5)) (local.get $widthF))
              (local.get $colsF)
            )
            (f64.const 0.5)
          )
        )
        (local.set $fl (f64.floor (local.get $fx)))
        (f64.store (local.get $colTxPtr) (f64.sub (local.get $fx) (local.get $fl)))
        (local.set $c0 (i32.trunc_f64_s (local.get $fl)))
        (if (i32.lt_s (local.get $c0) (i32.const 0)) (then (local.set $c0 (local.get $colsM1))))
        (local.set $c1 (i32.add (local.get $c0) (i32.const 1)))
        (if (i32.eq (local.get $c1) (local.get $cols)) (then (local.set $c1 (i32.const 0))))
        (i32.store (local.get $colP0Ptr) (i32.shl (local.get $c0) (i32.const 5)))
        (i32.store (local.get $colP1Ptr) (i32.shl (local.get $c1) (i32.const 5)))
      )
    )
  )

  ;; Shades and blends one full overview row [0, width) into `targetAlbedoPtr` using:
  ;; - 4-texel i32x4 fast skip on opaque water runs (`alpha === 255`),
  ;; - precomputed row-invariant column LUT (`colP0Ptr`, `colP1Ptr`, `colTxPtr`),
  ;; - 2 x f64x2 SIMD channel interpolation + RGB blending + exact 4-op `round255`.
  ;; Returns 1 if any byte in `targetAlbedoPtr` changed, else 0.
  (func (export "applyPlantsRow")
    (param $stripPtr i32)
    (param $colP0Ptr i32)
    (param $colP1Ptr i32)
    (param $colTxPtr i32)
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
    (local $nRgba i32)
    (local $changed i32)
    (local $p0 i32)
    (local $p1 i32)

    (local $oneMinusShoreMin f64)
    (local $h f64)
    (local $haw f64)
    (local $t f64)
    (local $altFactor f64)
    (local $totalWeight f64)
    (local $shoreFactor f64)
    (local $effBio f64)
    (local $rawCov f64)
    (local $cov f64)

    (local $vZero v128)
    (local $vOne v128)
    (local $vHalf v128)
    (local $v255F v128)
    (local $vInv255 v128)
    (local $v255I v128)
    (local $vRgbaQuad v128)
    (local $vTgtQuad v128)
    (local $vTx v128)
    (local $v1mTx v128)
    (local $vWR v128)
    (local $vGB v128)
    (local $vInvW v128)
    (local $vCR v128)
    (local $vCGB v128)
    (local $vBytes v128)
    (local $vAR v128)
    (local $vAGB v128)
    (local $vDR v128)
    (local $vDGB v128)
    (local $vScale v128)
    (local $vVR v128)
    (local $vVGB v128)
    (local $vOutR v128)
    (local $vOutGB v128)

    (local.set $changed (i32.const 0))
    (local.set $oneMinusShoreMin (f64.sub (f64.const 1) (f64.const 0.55)))
    (local.set $vZero (v128.const f64x2 0.0 0.0))
    (local.set $vOne (v128.const f64x2 1.0 1.0))
    (local.set $vHalf (v128.const f64x2 0.5 0.5))
    (local.set $v255F (v128.const f64x2 255.0 255.0))
    (local.set $vInv255 (v128.const f64x2 0.00392156862745098033773 0.00392156862745098033773))
    (local.set $v255I (v128.const i32x4 255 255 255 255))

    (local.set $x (i32.const 0))
    (if (i32.gt_s (local.get $width) (i32.const 0))
      (then
        (loop $xLoop
          (local.set $o (i32.shl (local.get $x) (i32.const 2)))
          (local.set $rgba (i32.load (i32.add (local.get $baseAlbedoPtr) (local.get $o))))
          (local.set $nRgba (local.get $rgba))

          (block $writeTexel
            (if (i32.eq (i32.shr_u (local.get $rgba) (i32.const 24)) (i32.const 255))
              (then
                ;; 4-texel SIMD fast skip when hitting a contiguous opaque water run (0 cost on land).
                (if (i32.le_s (i32.add (local.get $x) (i32.const 4)) (local.get $width))
                  (then
                    (local.set $vRgbaQuad (v128.load align=4 (i32.add (local.get $baseAlbedoPtr) (local.get $o))))
                    (if (i32x4.all_true (i32x4.eq (i32x4.shr_u (local.get $vRgbaQuad) (i32.const 24)) (local.get $v255I)))
                      (then
                        (local.set $vTgtQuad (v128.load align=4 (i32.add (local.get $targetAlbedoPtr) (local.get $o))))
                        (if (i32.eqz (i32x4.all_true (i32x4.eq (local.get $vRgbaQuad) (local.get $vTgtQuad))))
                          (then
                            (v128.store align=4 (i32.add (local.get $targetAlbedoPtr) (local.get $o)) (local.get $vRgbaQuad))
                            (local.set $changed (i32.const 1))
                          )
                        )
                        (local.set $x (i32.add (local.get $x) (i32.const 4)))
                        (br_if $xLoop (i32.lt_s (local.get $x) (local.get $width)))
                        (return (local.get $changed))
                      )
                    )
                  )
                )
                (br $writeTexel)
              )
            )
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
                        (else (if (f64.gt (local.get $t) (f64.const 1)) (then (local.set $t (f64.const 1)))))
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

            ;; Row-invariant column LUT lookup + SIMD [totalWeight, sumR] interpolation.
            (local.set $p0 (i32.add (local.get $stripPtr) (i32.load (i32.add (local.get $colP0Ptr) (local.get $o)))))
            (local.set $p1 (i32.add (local.get $stripPtr) (i32.load (i32.add (local.get $colP1Ptr) (local.get $o)))))
            (local.set $vTx (f64x2.splat (f64.load (i32.add (local.get $colTxPtr) (i32.shl (local.get $x) (i32.const 3))))))
            (local.set $v1mTx (f64x2.sub (local.get $vOne) (local.get $vTx)))

            (local.set $vWR
              (f64x2.add
                (f64x2.mul (v128.load (local.get $p0)) (local.get $v1mTx))
                (f64x2.mul (v128.load (local.get $p1)) (local.get $vTx))
              )
            )
            (local.set $totalWeight (f64x2.extract_lane 0 (local.get $vWR)))
            (br_if $writeTexel (i32.eqz (f64.gt (local.get $totalWeight) (f64.const 0))))

            (local.set $shoreFactor
              (if (result f64) (f64.ge (local.get $haw) (f64.const 6))
                (then (f64.const 1))
                (else
                  (local.set $t (f64.div (local.get $haw) (f64.const 6)))
                  (if (f64.lt (local.get $t) (f64.const 0))
                    (then (local.set $t (f64.const 0)))
                    (else (if (f64.gt (local.get $t) (f64.const 1)) (then (local.set $t (f64.const 1)))))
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
            (br_if $writeTexel (i32.eqz (f64.gt (local.get $cov) (f64.const 0))))

            ;; SIMD [sumG, sumB] interpolation + normalized RGB clamp + exact lerp + 4-op round255.
            (local.set $vGB
              (f64x2.add
                (f64x2.mul (v128.load offset=16 (local.get $p0)) (local.get $v1mTx))
                (f64x2.mul (v128.load offset=16 (local.get $p1)) (local.get $vTx))
              )
            )
            (local.set $vInvW (f64x2.splat (f64.div (f64.const 1) (local.get $totalWeight))))
            (local.set $vCR (f64x2.pmin (local.get $vOne) (f64x2.pmax (local.get $vZero) (f64x2.mul (local.get $vWR) (local.get $vInvW)))))
            (local.set $vCGB (f64x2.pmin (local.get $vOne) (f64x2.pmax (local.get $vZero) (f64x2.mul (local.get $vGB) (local.get $vInvW)))))

            (local.set $vBytes
              (i32x4.extend_low_i16x8_u
                (i16x8.extend_low_i8x16_u
                  (i32x4.splat (local.get $rgba))
                )
              )
            )
            ;; vAR = [bA*INV_255 (unused), bR*INV_255], vAGB = [bG*INV_255, bB*INV_255]
            (local.set $vAR
              (f64x2.mul
                (f64x2.convert_low_i32x4_u
                  (i8x16.shuffle 12 13 14 15 0 1 2 3 0 0 0 0 0 0 0 0 (local.get $vBytes) (local.get $vBytes))
                )
                (local.get $vInv255)
              )
            )
            (local.set $vAGB
              (f64x2.mul
                (f64x2.convert_low_i32x4_u
                  (i8x16.shuffle 4 5 6 7 8 9 10 11 0 0 0 0 0 0 0 0 (local.get $vBytes) (local.get $vBytes))
                )
                (local.get $vInv255)
              )
            )
            (local.set $vDR (f64x2.sub (local.get $vCR) (local.get $vAR)))
            (local.set $vDGB (f64x2.sub (local.get $vCGB) (local.get $vAGB)))

            (if (f64.lt (local.get $cov) (f64.const 0.5))
              (then
                (local.set $vScale (f64x2.splat (local.get $cov)))
                (local.set $vVR (f64x2.add (local.get $vAR) (f64x2.mul (local.get $vDR) (local.get $vScale))))
                (local.set $vVGB (f64x2.add (local.get $vAGB) (f64x2.mul (local.get $vDGB) (local.get $vScale))))
              )
              (else
                (local.set $vScale (f64x2.splat (f64.sub (f64.const 1) (local.get $cov))))
                (local.set $vVR (f64x2.sub (local.get $vCR) (f64x2.mul (local.get $vDR) (local.get $vScale))))
                (local.set $vVGB (f64x2.sub (local.get $vCGB) (f64x2.mul (local.get $vDGB) (local.get $vScale))))
              )
            )

            (local.set $vVR (f64x2.mul (f64x2.pmin (local.get $vOne) (f64x2.pmax (local.get $vZero) (local.get $vVR))) (local.get $v255F)))
            (local.set $vVGB (f64x2.mul (f64x2.pmin (local.get $vOne) (f64x2.pmax (local.get $vZero) (local.get $vVGB))) (local.get $v255F)))

            (local.set $vOutR
              (i32x4.trunc_sat_f64x2_s_zero
                (v128.and (f64x2.add (local.get $vVR) (local.get $vHalf)) (f64x2.ge (local.get $vVR) (local.get $vHalf)))
              )
            )
            (local.set $vOutGB
              (i32x4.trunc_sat_f64x2_s_zero
                (v128.and (f64x2.add (local.get $vVGB) (local.get $vHalf)) (f64x2.ge (local.get $vVGB) (local.get $vHalf)))
              )
            )

            (local.set $nRgba
              (i32.or
                (i32.or
                  (i32x4.extract_lane 1 (local.get $vOutR))
                  (i32.shl (i32x4.extract_lane 0 (local.get $vOutGB)) (i32.const 8))
                )
                (i32.or
                  (i32.shl (i32x4.extract_lane 1 (local.get $vOutGB)) (i32.const 16))
                  (i32.and (local.get $rgba) (i32.const -16777216))
                )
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
          (br_if $xLoop (i32.lt_s (local.get $x) (local.get $width)))
        )
      )
    )
    (local.get $changed)
  )
)

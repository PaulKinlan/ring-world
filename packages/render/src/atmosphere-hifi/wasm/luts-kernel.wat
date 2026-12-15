;; Hand-written zero-import WASM 2.0 SIMD (v128 / f32x4, 0 Relaxed SIMD) WAT kernel for atmosphere-hifi CPU LUT builders (#736, #6675).
;; - buildTransmittanceLut: 4-step-parallel f32x4 $exp4 quadrature (2x fewer exp4 calls, zero scalar calls in step loop).
;; - buildMultiScatterLut: (j, d) ray march hoisted outside sunCos i-loop + ground bounce hoisted to row end + active sunHVis skip.
;; - buildSkyViewLut: O(height*steps + width*height) algebraic factoring of pr(mu)/pm(mu) outside ray march.
;;
;; Memory layout (starts at 6 pages = 393,216 B, grown up to 256 pages by host; all buffers 16-byte aligned):
;;   0..111    f64[14]  scalars: airThicknessM, rayScaleH, mieScaleH, ozCenter, ozHalfW, mieScat, mieExt, mieG, sunDir[0..2], camH, sunHVis, sunTransU
;;   128..207  f32x4[5] RGB vectors: rayleighBeta, ozoneExtinction, groundAlbedo, starRadiance, nightTintScaled
;;   256..295  i32[10]  descriptors: transPtr, transW, transH, msPtr, msW, msH, outPtr, scratchOrTrans1DPtr, ms1DPtr, azPtr
;;   448..511  scratch  evalMedium4 (rs, scat, ext) & stepInteg4 (stepT)
;;   512+      1D column LUTs / scratch / packed RGBA f32 LUT buffers
(module
  (memory (export "mem") 6 256)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.ne (local.get $x) (local.get $x))
      (then (local.get $lo))
      (else (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $x))))
    )
  )

  ;; 4-lane SIMD f32x4 exp(x) with Cody-Waite ln(2) range reduction + degree-6 polynomial + underflow mask.
  (func $exp4 (param $x v128) (result v128)
    (local $xc v128) (local $fx v128) (local $r v128) (local $p v128) (local $one v128)
    (local.set $one (f32x4.splat (f32.const 1.0)))
    (local.set $xc (f32x4.min (f32x4.max (local.get $x) (f32x4.splat (f32.const -87.0))) (f32x4.splat (f32.const 88.0))))
    (local.set $fx (f32x4.nearest (f32x4.mul (local.get $xc) (f32x4.splat (f32.const 1.4426950408889634)))))
    (local.set $r
      (f32x4.sub
        (f32x4.sub (local.get $xc) (f32x4.mul (local.get $fx) (f32x4.splat (f32.const 0.693145751953125))))
        (f32x4.mul (local.get $fx) (f32x4.splat (f32.const 1.428606765330187e-6)))
      )
    )
    (local.set $p
      (f32x4.add (local.get $one)
        (f32x4.mul (local.get $r)
          (f32x4.add (local.get $one)
            (f32x4.mul (local.get $r)
              (f32x4.add (f32x4.splat (f32.const 0.5))
                (f32x4.mul (local.get $r)
                  (f32x4.add (f32x4.splat (f32.const 0.16666667))
                    (f32x4.mul (local.get $r)
                      (f32x4.add (f32x4.splat (f32.const 0.041666668))
                        (f32x4.mul (local.get $r)
                          (f32x4.add (f32x4.splat (f32.const 0.008333334))
                            (f32x4.mul (local.get $r) (f32x4.splat (f32.const 0.0013888889)))
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
    (v128.and
      (f32x4.mul (local.get $p) (i32x4.shl (i32x4.add (i32x4.trunc_sat_f32x4_s (local.get $fx)) (i32x4.splat (i32.const 127))) (i32.const 23)))
      (f32x4.gt (local.get $x) (f32x4.splat (f32.const -87.33)))
    )
  )

  (func $hsum4 (param $v v128) (result f32)
    (f32.add
      (f32.add (f32x4.extract_lane 0 (local.get $v)) (f32x4.extract_lane 1 (local.get $v)))
      (f32.add (f32x4.extract_lane 2 (local.get $v)) (f32x4.extract_lane 3 (local.get $v)))
    )
  )

  ;; Returns [a, a*r, a*r^2, a*r^3] and splat(r^4).
  (func $geom4 (param $a f32) (param $r f32) (result v128 v128)
    (local $r2 f32)
    (local.set $r2 (f32.mul (local.get $r) (local.get $r)))
    (f32x4.mul (f32x4.splat (local.get $a))
      (f32x4.replace_lane 3
        (f32x4.replace_lane 2
          (f32x4.replace_lane 1 (f32x4.splat (f32.const 1.0)) (local.get $r))
          (local.get $r2))
        (f32.mul (local.get $r2) (local.get $r))))
    (f32x4.splat (f32.mul (local.get $r2) (local.get $r2)))
  )

  (func $slabDist (param $hM f64) (param $cosZ f64) (param $airM f64) (param $monotonic i32) (result f64)
    (local $h f64) (local $d f64) (local $nc f64)
    (local.set $h (call $clamp (local.get $hM) (f64.const 0.0) (local.get $airM)))
    (if (result f64) (f64.ge (local.get $cosZ) (f64.const 0.0))
      (then
        (local.set $d (f64.max (f64.const 0.0) (f64.sub (local.get $airM) (local.get $h))))
        (select (f64.div (local.get $d) (local.get $cosZ)) (f64.const 450000.0) (f64.gt (f64.mul (local.get $cosZ) (f64.const 450000.0)) (local.get $d)))
      )
      (else
        (local.set $nc (f64.neg (local.get $cosZ)))
        (if (result f64) (local.get $monotonic)
          (then (f64.add (f64.const 450000.0) (f64.mul (local.get $nc) (f64.const 1500000.0))))
          (else (select (f64.div (local.get $h) (local.get $nc)) (f64.const 450000.0) (f64.gt (f64.mul (local.get $nc) (f64.const 450000.0)) (local.get $h))))
        )
      )
    )
  )

  (func $normCoord (param $idx i32) (param $len i32) (param $empty f64) (result f64)
    (if (result f64) (i32.gt_s (local.get $len) (i32.const 1))
      (then (f64.div (f64.convert_i32_s (local.get $idx)) (f64.convert_i32_s (i32.sub (local.get $len) (i32.const 1)))))
      (else (local.get $empty))
    )
  )

  ;; Pre-bakes horizontal u slice across all rows 0..h-1 of an RGBA f32 LUT into strided f32x4 * h at out1D.
  (func $bakeCol1D (param $ptr i32) (param $w i32) (param $h i32) (param $u f64) (param $out1D i32) (param $outStride i32)
    (local $fx f64) (local $x0 i32) (local $x1 i32) (local $tx v128) (local $omx v128)
    (local $j i32) (local $p0 i32) (local $p1 i32) (local $dst i32)
    (local.set $fx (f64.mul (call $clamp (local.get $u) (f64.const 0.0) (f64.const 1.0)) (f64.convert_i32_s (i32.sub (local.get $w) (i32.const 1)))))
    (local.set $x0 (i32.trunc_sat_f64_s (f64.floor (local.get $fx))))
    (local.set $x1 (select (i32.sub (local.get $w) (i32.const 1)) (i32.add (local.get $x0) (i32.const 1)) (i32.ge_s (i32.add (local.get $x0) (i32.const 1)) (local.get $w))))
    (local.set $tx (f32x4.splat (f32.demote_f64 (f64.sub (local.get $fx) (f64.convert_i32_s (local.get $x0))))))
    (local.set $omx (f32x4.sub (f32x4.splat (f32.const 1.0)) (local.get $tx)))
    (local.set $dst (local.get $out1D))
    (loop $J
      (local.set $p0 (i32.add (local.get $ptr) (i32.shl (i32.add (i32.mul (local.get $j) (local.get $w)) (local.get $x0)) (i32.const 4))))
      (local.set $p1 (i32.add (local.get $ptr) (i32.shl (i32.add (i32.mul (local.get $j) (local.get $w)) (local.get $x1)) (i32.const 4))))
      (v128.store (local.get $dst)
        (f32x4.add (f32x4.mul (v128.load (local.get $p0)) (local.get $omx)) (f32x4.mul (v128.load (local.get $p1)) (local.get $tx)))
      )
      (local.set $dst (i32.add (local.get $dst) (local.get $outStride)))
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $J (i32.lt_s (local.get $j) (local.get $h)))
    )
  )

  ;; Computes (y0_byteOff, y1_byteOff, ty, omty) for vertical LUT sampling with row stride.
  (func $vertCoords (param $h i32) (param $v f64) (param $rowStride i32) (result i32 i32 v128 v128)
    (local $fy f64) (local $y0 i32) (local $y1 i32) (local $ty v128)
    (local.set $fy (f64.mul (call $clamp (local.get $v) (f64.const 0.0) (f64.const 1.0)) (f64.convert_i32_s (i32.sub (local.get $h) (i32.const 1)))))
    (local.set $y0 (i32.trunc_sat_f64_s (f64.floor (local.get $fy))))
    (local.set $y1 (select (i32.sub (local.get $h) (i32.const 1)) (i32.add (local.get $y0) (i32.const 1)) (i32.ge_s (i32.add (local.get $y0) (i32.const 1)) (local.get $h))))
    (local.set $ty (f32x4.splat (f32.demote_f64 (f64.sub (local.get $fy) (f64.convert_i32_s (local.get $y0))))))
    (i32.mul (local.get $y0) (local.get $rowStride))
    (i32.mul (local.get $y1) (local.get $rowStride))
    (f32x4.sub (f32x4.splat (f32.const 1.0)) (local.get $ty))
    (local.get $ty)
  )

  (func $sample1D (param $colPtr i32) (param $h i32) (param $v f64) (result v128)
    (local $o0 i32) (local $o1 i32) (local $omty v128) (local $ty v128)
    (call $vertCoords (local.get $h) (local.get $v) (i32.const 16))
    (local.set $ty) (local.set $omty) (local.set $o1) (local.set $o0)
    (f32x4.add
      (f32x4.mul (v128.load (i32.add (local.get $colPtr) (local.get $o0))) (local.get $omty))
      (f32x4.mul (v128.load (i32.add (local.get $colPtr) (local.get $o1))) (local.get $ty))
    )
  )

  ;; Shared SIMD slab-integration step: given ext and dtV, computes integ and writes stepT to scratch 496.
  (func $stepInteg4 (param $ext v128) (param $dtV v128) (result v128)
    (local $st v128)
    (local.set $st (call $exp4 (f32x4.mul (f32x4.neg (local.get $ext)) (local.get $dtV))))
    (v128.store (i32.const 496) (local.get $st))
    (v128.bitselect
      (f32x4.div (f32x4.sub (f32x4.splat (f32.const 1.0)) (local.get $st)) (local.get $ext))
      (local.get $dtV)
      (f32x4.gt (local.get $ext) (f32x4.splat (f32.const 1e-12)))
    )
  )

  ;; Evaluates medium at altitude y; writes rs (448), scat (464), ext (480) and returns msVal.
  (func $evalMedium4 (param $y f64) (result f32)
    (local $dens v128) (local $rs v128) (local $msVal f32)
    (local.set $dens
      (call $exp4
        (f32x4.replace_lane 1
          (f32x4.replace_lane 0 (f32x4.splat (f32.const -100.0)) (f32.demote_f64 (f64.mul (local.get $y) (f64.load (i32.const 224)))))
          (f32.demote_f64 (f64.mul (local.get $y) (f64.load (i32.const 232))))
        )
      )
    )
    (local.set $dens
      (f32x4.replace_lane 2 (local.get $dens)
        (f32.demote_f64 (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.mul (f64.abs (f64.sub (local.get $y) (f64.load (i32.const 24)))) (f64.load (i32.const 240))))))
      )
    )
    (local.set $rs (f32x4.mul (v128.load (i32.const 128)) (f32x4.splat (f32x4.extract_lane 0 (local.get $dens)))))
    (local.set $msVal (f32.mul (f32.demote_f64 (f64.load (i32.const 40))) (f32x4.extract_lane 1 (local.get $dens))))
    (v128.store (i32.const 448) (local.get $rs))
    (v128.store (i32.const 464) (f32x4.add (local.get $rs) (f32x4.splat (local.get $msVal))))
    (v128.store (i32.const 480)
      (f32x4.add
        (f32x4.add (local.get $rs) (f32x4.splat (f32.mul (f32.demote_f64 (f64.load (i32.const 48))) (f32x4.extract_lane 1 (local.get $dens)))))
        (f32x4.mul (v128.load (i32.const 144)) (f32x4.splat (f32x4.extract_lane 2 (local.get $dens))))
      )
    )
    (local.get $msVal)
  )

  ;; Builds Transmittance LUT (w x h RGBA f32 at outPtr = i32[280]) with 1-exp4-per-texel SIMD geometric quadrature.
  (func (export "buildTransmittanceLut") (param $w i32) (param $h i32) (param $steps i32)
    (local $airM f64) (local $invRayH f64) (local $invMieH f64) (local $ozC f64) (local $invOzW f64)
    (local $vOzC v128) (local $vInvOzW v128) (local $vRayB v128) (local $vOzE v128) (local $mieExt f32)
    (local $j i32) (local $i i32) (local $s i32) (local $k i32) (local $out i32)
    (local $hM f64) (local $u f64) (local $t f64) (local $cosZ f64)
    (local $distM f64) (local $dt f64) (local $effCos f64) (local $dy f64) (local $y0 f64)
    (local $vHm v128) (local $vDy v128) (local $vS4 v128) (local $vStep4 v128) (local $y4 v128) (local $vMask v128) (local $vK v128)
    (local $vZero v128) (local $vOne v128)
    (local $sumRay v128) (local $sumMie v128) (local $sumOz v128) (local $tau v128)
    (local $e v128)
    (local $ray4 v128) (local $mie4 v128) (local $rs4 v128) (local $ms4 v128)
    (local $clampCnt f32) (local $rayTot f32) (local $mieTot f32) (local $ozTot f32) (local $oz0 f32)

    (local.set $airM (f64.load (i32.const 0)))
    (local.set $invRayH (f64.load (i32.const 224)))
    (local.set $invMieH (f64.load (i32.const 232)))
    (local.set $ozC (f64.load (i32.const 24)))
    (local.set $invOzW (f64.load (i32.const 240)))
    (local.set $vOzC (f32x4.splat (f32.demote_f64 (local.get $ozC))))
    (local.set $vInvOzW (f32x4.splat (f32.demote_f64 (local.get $invOzW))))
    (local.set $vRayB (v128.load (i32.const 128)))
    (local.set $vOzE (v128.load (i32.const 144)))
    (local.set $mieExt (f32.demote_f64 (f64.load (i32.const 48))))
    (local.set $oz0 (f32.demote_f64 (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.mul (local.get $ozC) (local.get $invOzW))))))
    (local.set $vOne (f32x4.splat (f32.const 1.0)))
    (local.set $vStep4 (f32x4.splat (f32.const 4.0)))
    (local.set $out (i32.load (i32.const 280)))

    (loop $J
      (local.set $hM (f64.mul (call $normCoord (local.get $j) (local.get $h) (f64.const 0.0)) (local.get $airM)))
      (local.set $vHm (f32x4.splat (f32.demote_f64 (local.get $hM))))
      (local.set $i (i32.const 0))
      (loop $I
        (local.set $u (call $normCoord (local.get $i) (local.get $w) (f64.const 0.0)))
        (if (f64.ge (local.get $u) (f64.const 0.5))
          (then (local.set $t (f64.sub (f64.mul (f64.const 2.0) (local.get $u)) (f64.const 1.0))) (local.set $cosZ (f64.mul (local.get $t) (local.get $t))))
          (else (local.set $t (f64.sub (f64.const 1.0) (f64.mul (f64.const 2.0) (local.get $u)))) (local.set $cosZ (f64.mul (f64.const -0.15) (f64.mul (local.get $t) (local.get $t)))))
        )
        (local.set $distM (call $slabDist (local.get $hM) (local.get $cosZ) (local.get $airM) (i32.const 1)))
        (if (f64.le (local.get $distM) (f64.const 0.0))
          (then (v128.store (local.get $out) (local.get $vOne)))
          (else
            (local.set $dt (f64.div (local.get $distM) (f64.convert_i32_s (local.get $steps))))
            (local.set $effCos (select (local.get $cosZ) (f64.mul (local.get $cosZ) (f64.const 0.25)) (f64.ge (local.get $cosZ) (f64.const 0.0))))
            (local.set $dy (f64.mul (local.get $effCos) (local.get $dt)))
            (local.set $k (local.get $steps))
            (if (f64.lt (local.get $dy) (f64.const 0.0))
              (then
                (local.set $k (i32.trunc_sat_f64_s (f64.ceil (f64.sub (f64.div (f64.neg (local.get $hM)) (local.get $dy)) (f64.const 0.5)))))
                (if (i32.lt_s (local.get $k) (i32.const 0)) (then (local.set $k (i32.const 0))))
                (if (i32.gt_s (local.get $k) (local.get $steps)) (then (local.set $k (local.get $steps))))
              )
            )
            (local.set $clampCnt (f32.convert_i32_s (i32.sub (local.get $steps) (local.get $k))))
            (local.set $rayTot (local.get $clampCnt))
            (local.set $mieTot (local.get $clampCnt))
            (local.set $ozTot (f32.mul (local.get $clampCnt) (local.get $oz0)))

            (if (i32.gt_s (local.get $k) (i32.const 0))
              (then
                (local.set $y0 (f64.add (local.get $hM) (f64.mul (f64.const 0.5) (local.get $dy))))
                (local.set $e
                  (call $exp4
                    (f32x4.replace_lane 3
                      (f32x4.replace_lane 2
                        (f32x4.replace_lane 1
                          (f32x4.splat (f32.demote_f64 (f64.mul (local.get $y0) (local.get $invRayH))))
                          (f32.demote_f64 (f64.mul (local.get $dy) (local.get $invRayH))))
                        (f32.demote_f64 (f64.mul (local.get $y0) (local.get $invMieH))))
                      (f32.demote_f64 (f64.mul (local.get $dy) (local.get $invMieH))))))
                (call $geom4 (f32x4.extract_lane 0 (local.get $e)) (f32x4.extract_lane 1 (local.get $e)))
                (local.set $rs4) (local.set $ray4)
                (call $geom4 (f32x4.extract_lane 2 (local.get $e)) (f32x4.extract_lane 3 (local.get $e)))
                (local.set $ms4) (local.set $mie4)
                (local.set $vDy (f32x4.splat (f32.demote_f64 (local.get $dy))))
                (local.set $vS4 (v128.const f32x4 0.5 1.5 2.5 3.5))
                (local.set $vK (f32x4.splat (f32.convert_i32_s (local.get $k))))
                (local.set $sumRay (local.get $vZero))
                (local.set $sumMie (local.get $vZero))
                (local.set $sumOz (local.get $vZero))
                (local.set $s (i32.const 0))
                (loop $sFast
                  (local.set $vMask (f32x4.lt (local.get $vS4) (local.get $vK)))
                  (local.set $sumRay (f32x4.add (local.get $sumRay) (v128.and (local.get $vMask) (local.get $ray4))))
                  (local.set $sumMie (f32x4.add (local.get $sumMie) (v128.and (local.get $vMask) (local.get $mie4))))
                  (local.set $y4 (f32x4.add (local.get $vHm) (f32x4.mul (local.get $vS4) (local.get $vDy))))
                  (local.set $sumOz (f32x4.add (local.get $sumOz) (v128.and (local.get $vMask) (f32x4.max (local.get $vZero) (f32x4.sub (local.get $vOne) (f32x4.mul (f32x4.abs (f32x4.sub (local.get $y4) (local.get $vOzC))) (local.get $vInvOzW)))))))
                  (local.set $ray4 (f32x4.mul (local.get $ray4) (local.get $rs4)))
                  (local.set $mie4 (f32x4.mul (local.get $mie4) (local.get $ms4)))
                  (local.set $vS4 (f32x4.add (local.get $vS4) (local.get $vStep4)))
                  (local.set $s (i32.add (local.get $s) (i32.const 4)))
                  (br_if $sFast (i32.lt_s (local.get $s) (local.get $k)))
                )
                (local.set $rayTot (f32.add (local.get $rayTot) (call $hsum4 (local.get $sumRay))))
                (local.set $mieTot (f32.add (local.get $mieTot) (call $hsum4 (local.get $sumMie))))
                (local.set $ozTot (f32.add (local.get $ozTot) (call $hsum4 (local.get $sumOz))))
              )
            )

            (local.set $tau
              (f32x4.mul
                (f32x4.add
                  (f32x4.add
                    (f32x4.mul (local.get $vRayB) (f32x4.splat (local.get $rayTot)))
                    (f32x4.splat (f32.mul (local.get $mieTot) (local.get $mieExt)))
                  )
                  (f32x4.mul (local.get $vOzE) (f32x4.splat (local.get $ozTot)))
                )
                (f32x4.splat (f32.demote_f64 (local.get $dt)))
              )
            )
            (v128.store (local.get $out) (f32x4.replace_lane 3 (call $exp4 (f32x4.neg (local.get $tau))) (f32.const 1.0)))
          )
        )
        (local.set $out (i32.add (local.get $out) (i32.const 16)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $I (i32.lt_s (local.get $i) (local.get $w)))
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $J (i32.lt_s (local.get $j) (local.get $h)))
    )
  )

  ;; Builds Multi-Scattering LUT (size x size RGBA f32 at outPtr = i32[280]) with (j, d) ray march hoisted outside i.
  ;; Scratch layout starting at scratchPtr = i32[284]:
  ;;   transTable:     transH * size * 16 B (row-major [y][i])
  ;;   vGroundMul:     size * 16 B
  ;;   l2Buf:          size * 16 B
  ;;   sunVisBuf:      size * 4 B (pre-filled by host: 0.07957747 * sunHVis[i])
  ;;   groundScaleBuf: size * 4 B (pre-filled by host: 0.318309886 * max(0, sunCos[i]) * sunHVis[i])
  ;;   transUBuf:      size * 8 B (pre-filled by host: transCosToU(sunCos[i]))
  (func (export "buildMultiScatterLut") (param $size i32) (param $raySteps i32) (param $firstActive i32) (param $firstPos i32)
    (local $airM f64) (local $invAirM f64)
    (local $vAlb v128) (local $vStar v128) (local $vOne v128) (local $vZero v128)
    (local $transPtr i32) (local $transW i32) (local $transH i32) (local $baseOut i32)
    (local $transTbl i32) (local $rowBytes i32) (local $groundBuf i32) (local $l2Buf i32)
    (local $sunVisBuf i32) (local $gScaleBuf i32) (local $transUBuf i32)
    (local $i i32) (local $j i32) (local $d i32) (local $s i32) (local $out i32)
    (local $hM f64) (local $z f64) (local $dist f64) (local $dt f64) (local $y f64)
    (local $dtV v128) (local $scat v128) (local $ext v128) (local $st v128) (local $integ v128) (local $acc v128) (local $wV v128) (local $wStar v128) (local $fMs v128) (local $accG v128)
    (local $y0Off i32) (local $y1Off i32) (local $omty v128) (local $ty v128) (local $p0 i32) (local $p1 i32) (local $sunT v128) (local $acc16 i32)
    (local $invDenom v128) (local $fAvg f32) (local $psi v128)

    (local.set $airM (f64.load (i32.const 0)))
    (local.set $invAirM (f64.load (i32.const 104)))
    (local.set $vAlb (v128.load (i32.const 160)))
    (local.set $vStar (v128.load (i32.const 176)))
    (local.set $vOne (f32x4.splat (f32.const 1.0)))
    (local.set $transPtr (i32.load (i32.const 256)))
    (local.set $transW (i32.load (i32.const 260)))
    (local.set $transH (i32.load (i32.const 264)))
    (local.set $baseOut (i32.load (i32.const 280)))
    (local.set $transTbl (i32.load (i32.const 284)))
    (local.set $rowBytes (i32.shl (local.get $size) (i32.const 4)))
    (local.set $groundBuf (i32.add (local.get $transTbl) (i32.mul (local.get $transH) (local.get $rowBytes))))
    (local.set $l2Buf (i32.add (local.get $groundBuf) (local.get $rowBytes)))
    (local.set $sunVisBuf (i32.add (local.get $l2Buf) (local.get $rowBytes)))
    (local.set $gScaleBuf (i32.add (local.get $sunVisBuf) (i32.shl (local.get $size) (i32.const 2))))
    (local.set $transUBuf (i32.add (local.get $gScaleBuf) (i32.shl (local.get $size) (i32.const 2))))

    (loop $preI
      (local.set $acc16 (i32.shl (local.get $i) (i32.const 4)))
      (call $bakeCol1D (local.get $transPtr) (local.get $transW) (local.get $transH)
        (f64.load (i32.add (local.get $transUBuf) (i32.shl (local.get $i) (i32.const 3))))
        (i32.add (local.get $transTbl) (local.get $acc16)) (local.get $rowBytes))
      (v128.store (i32.add (local.get $groundBuf) (local.get $acc16))
        (f32x4.mul
          (f32x4.mul (local.get $vAlb) (f32x4.splat (f32.load (i32.add (local.get $gScaleBuf) (i32.shl (local.get $i) (i32.const 2))))))
          (f32x4.mul (local.get $vStar) (v128.load (i32.add (local.get $transTbl) (local.get $acc16))))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $preI (i32.lt_s (local.get $i) (local.get $size)))
    )

    (loop $J
      (local.set $hM (f64.mul (call $normCoord (local.get $j) (local.get $size) (f64.const 0.0)) (local.get $airM)))
      (memory.fill (local.get $l2Buf) (i32.const 0) (local.get $rowBytes))
      (local.set $fMs (local.get $vZero))
      (local.set $accG (local.get $vZero))
      (local.set $d (i32.const 0))

      (loop $D
        (local.set $z (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.03125) (f64.add (f64.convert_i32_s (local.get $d)) (f64.const 0.5)))))
        (local.set $dist (call $slabDist (local.get $hM) (local.get $z) (local.get $airM) (i32.const 0)))
        (local.set $dt (f64.div (local.get $dist) (f64.convert_i32_s (local.get $raySteps))))
        (local.set $dtV (f32x4.splat (f32.demote_f64 (local.get $dt))))
        (local.set $acc (local.get $vOne))
        (local.set $s (i32.const 0))

        (loop $S
          (local.set $y (call $clamp (f64.add (local.get $hM) (f64.mul (local.get $z) (f64.mul (f64.add (f64.convert_i32_s (local.get $s)) (f64.const 0.5)) (local.get $dt)))) (f64.const 0.0) (local.get $airM)))
          (drop (call $evalMedium4 (local.get $y)))
          (local.set $scat (v128.load (i32.const 464)))
          (local.set $ext (v128.load (i32.const 480)))
          (local.set $integ (call $stepInteg4 (local.get $ext) (local.get $dtV)))
          (local.set $st (v128.load (i32.const 496)))
          (local.set $wV (f32x4.mul (f32x4.mul (local.get $acc) (local.get $scat)) (local.get $integ)))
          (local.set $fMs (f32x4.add (local.get $fMs) (local.get $wV)))
          (local.set $wStar (f32x4.mul (local.get $wV) (local.get $vStar)))

          (if (i32.lt_s (local.get $firstActive) (local.get $size))
            (then
              (call $vertCoords (local.get $transH) (f64.mul (local.get $y) (local.get $invAirM)) (local.get $rowBytes))
              (local.set $ty) (local.set $omty) (local.set $y1Off) (local.set $y0Off)
              (local.set $p0 (i32.add (local.get $transTbl) (local.get $y0Off)))
              (local.set $p1 (i32.add (local.get $transTbl) (local.get $y1Off)))
              (local.set $i (local.get $firstActive))
              (loop $I
                (local.set $acc16 (i32.shl (local.get $i) (i32.const 4)))
                (if (i32.and (f64.ge (local.get $y) (local.get $airM)) (i32.ge_s (local.get $i) (local.get $firstPos)))
                  (then (local.set $sunT (local.get $vOne)))
                  (else
                    (local.set $sunT
                      (f32x4.add
                        (f32x4.mul (v128.load (i32.add (local.get $p0) (local.get $acc16))) (local.get $omty))
                        (f32x4.mul (v128.load (i32.add (local.get $p1) (local.get $acc16))) (local.get $ty))
                      )
                    )
                  )
                )
                (v128.store (i32.add (local.get $l2Buf) (local.get $acc16))
                  (f32x4.add
                    (v128.load (i32.add (local.get $l2Buf) (local.get $acc16)))
                    (f32x4.mul (f32x4.mul (local.get $wStar) (local.get $sunT))
                      (f32x4.splat (f32.load (i32.add (local.get $sunVisBuf) (i32.shl (local.get $i) (i32.const 2)))))
                    )
                  )
                )
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br_if $I (i32.lt_s (local.get $i) (local.get $size)))
              )
            )
          )

          (local.set $acc (f32x4.mul (local.get $acc) (local.get $st)))
          (local.set $s (i32.add (local.get $s) (i32.const 1)))
          (br_if $S (i32.lt_s (local.get $s) (local.get $raySteps)))
        )

        (if (i32.and (f64.lt (local.get $z) (f64.const 0.0)) (f64.gt (f64.mul (f64.neg (local.get $z)) (f64.const 450000.0)) (local.get $hM)))
          (then (local.set $accG (f32x4.add (local.get $accG) (local.get $acc))))
        )

        (local.set $d (i32.add (local.get $d) (i32.const 1)))
        (br_if $D (i32.lt_s (local.get $d) (i32.const 64)))
      )

      (local.set $fMs (f32x4.add (local.get $fMs) (f32x4.mul (local.get $accG) (local.get $vAlb))))
      (local.set $fMs (f32x4.min (f32x4.max (f32x4.mul (local.get $fMs) (f32x4.splat (f32.const 0.015625))) (local.get $vZero)) (f32x4.splat (f32.const 0.9999))))
      (local.set $fAvg (f32.div (f32.add (f32.add (f32x4.extract_lane 0 (local.get $fMs)) (f32x4.extract_lane 1 (local.get $fMs))) (f32x4.extract_lane 2 (local.get $fMs))) (f32.const 3.0)))
      (local.set $invDenom (f32x4.div (f32x4.splat (f32.const 0.015625)) (f32x4.max (f32x4.sub (local.get $vOne) (local.get $fMs)) (f32x4.splat (f32.const 1e-4)))))

      (local.set $out (i32.add (local.get $baseOut) (i32.mul (local.get $j) (local.get $rowBytes))))
      (local.set $i (i32.const 0))
      (loop $Iw
        (local.set $acc16 (i32.shl (local.get $i) (i32.const 4)))
        (local.set $psi
          (if (result v128) (i32.ge_s (local.get $i) (local.get $firstActive))
            (then
              (f32x4.mul
                (f32x4.add
                  (v128.load (i32.add (local.get $l2Buf) (local.get $acc16)))
                  (f32x4.mul (local.get $accG) (v128.load (i32.add (local.get $groundBuf) (local.get $acc16))))
                )
                (local.get $invDenom)
              )
            )
            (else (local.get $vZero))
          )
        )
        (v128.store (local.get $out) (f32x4.replace_lane 3 (local.get $psi) (local.get $fAvg)))
        (local.set $out (i32.add (local.get $out) (i32.const 16)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $Iw (i32.lt_s (local.get $i) (local.get $size)))
      )

      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $J (i32.lt_s (local.get $j) (local.get $size)))
    )
  )

  ;; Builds Sky-View LUT (w x h RGBA f32 at outPtr = i32[280]) in O(h*steps + w*h) via phase factoring.
  ;; Host writes f64[12] = sunHVis, f64[15] = transCosToU(sz), azPtr = i32[292] ([cosAz, sinAz] * w),
  ;; and rowPtr = i32[296] ([cosEl, dz, dist] * h).
  (func (export "buildSkyViewLut") (param $w i32) (param $h i32) (param $steps i32)
    (local $airM f64) (local $invAirM f64)
    (local $camH f64) (local $sx f64) (local $sy f64) (local $sz f64)
    (local $g f64) (local $g2 f64) (local $cMieC f64)
    (local $vStar v128) (local $vNight v128) (local $vZero v128)
    (local $trans1D i32) (local $ms1D i32) (local $azPtr i32) (local $rowPtr i32) (local $transH i32) (local $msH i32)
    (local $j i32) (local $i i32) (local $s i32) (local $out i32)
    (local $rowOff i32) (local $cosEl f64) (local $dz f64) (local $dist f64)
    (local $azOff i32) (local $dx f64) (local $dy f64)
    (local $mu f64) (local $prV v128) (local $denom f64) (local $pmV v128) (local $tPrev f64)
    (local $fMid f64) (local $fNext f64) (local $tMid f64) (local $tNext f64) (local $dt f64) (local $dtV v128) (local $y f64)
    (local $rs v128) (local $msVal f32) (local $scat v128) (local $ext v128)
    (local $sunT v128) (local $msLut v128) (local $st v128) (local $integ v128) (local $accInteg v128)
    (local $acc v128) (local $vecRay v128) (local $vecMie v128) (local $vecOth v128) (local $transAvg f32)
    (local $sunLit v128) (local $szPos i32)

    (local.set $airM (f64.load (i32.const 0)))
    (local.set $invAirM (f64.load (i32.const 104)))
    (local.set $g (f64.load (i32.const 56)))
    (local.set $g2 (f64.mul (local.get $g) (local.get $g)))
    (local.set $cMieC (f64.load (i32.const 112)))
    (local.set $sx (f64.load (i32.const 64)))
    (local.set $sy (f64.load (i32.const 72)))
    (local.set $sz (f64.load (i32.const 80)))
    (local.set $szPos (f64.ge (local.get $sz) (f64.const 0.0)))
    (local.set $camH (f64.load (i32.const 88)))
    (local.set $vStar (f32x4.mul (v128.load (i32.const 176)) (f32x4.splat (f32.demote_f64 (f64.load (i32.const 96))))))
    (local.set $vNight (v128.load (i32.const 192)))
    (local.set $trans1D (i32.load (i32.const 284)))
    (local.set $ms1D (i32.load (i32.const 288)))
    (local.set $azPtr (i32.load (i32.const 292)))
    (local.set $rowPtr (i32.load (i32.const 296)))
    (local.set $transH (i32.load (i32.const 264)))
    (local.set $msH (i32.load (i32.const 276)))
    (local.set $out (i32.load (i32.const 280)))

    (call $bakeCol1D (i32.load (i32.const 256)) (i32.load (i32.const 260)) (local.get $transH) (f64.load (i32.const 120)) (local.get $trans1D) (i32.const 16))
    (call $bakeCol1D (i32.load (i32.const 268)) (i32.load (i32.const 272)) (local.get $msH) (call $clamp (f64.add (f64.mul (local.get $sz) (f64.const 0.5)) (f64.const 0.5)) (f64.const 0.0) (f64.const 1.0)) (local.get $ms1D) (i32.const 16))

    (loop $J
      (local.set $rowOff (i32.add (local.get $rowPtr) (i32.mul (local.get $j) (i32.const 24))))
      (local.set $cosEl (f64.load offset=0 (local.get $rowOff)))
      (local.set $dz (f64.load offset=8 (local.get $rowOff)))
      (local.set $dist (f64.load offset=16 (local.get $rowOff)))

      (if (f64.le (local.get $dist) (f64.const 0.0))
        (then
          (local.set $i (i32.const 0))
          (loop $Iz
            (v128.store (local.get $out) (f32x4.replace_lane 3 (local.get $vZero) (f32.const 1.0)))
            (local.set $out (i32.add (local.get $out) (i32.const 16)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $Iz (i32.lt_s (local.get $i) (local.get $w)))
          )
        )
        (else
          (local.set $acc (f32x4.splat (f32.const 1.0)))
          (local.set $vecRay (local.get $vZero))
          (local.set $vecMie (local.get $vZero))
          (local.set $vecOth (local.get $vZero))
          (local.set $tPrev (f64.const 0.0))
          (local.set $s (i32.const 0))

          (loop $S
            (local.set $fMid (f64.div (f64.add (f64.convert_i32_s (local.get $s)) (f64.const 0.5)) (f64.convert_i32_s (local.get $steps))))
            (local.set $fNext (f64.div (f64.convert_i32_s (i32.add (local.get $s) (i32.const 1))) (f64.convert_i32_s (local.get $steps))))
            (local.set $tMid (f64.mul (local.get $dist) (f64.mul (local.get $fMid) (local.get $fMid))))
            (local.set $tNext (f64.mul (local.get $dist) (f64.mul (local.get $fNext) (local.get $fNext))))
            (local.set $dt (f64.sub (local.get $tNext) (local.get $tPrev)))
            (local.set $tPrev (local.get $tNext))
            (local.set $dtV (f32x4.splat (f32.demote_f64 (local.get $dt))))

            (local.set $y (call $clamp (f64.add (local.get $camH) (f64.mul (local.get $dz) (local.get $tMid))) (f64.const 0.0) (local.get $airM)))
            (local.set $msVal (call $evalMedium4 (local.get $y)))
            (local.set $rs (v128.load (i32.const 448)))
            (local.set $scat (v128.load (i32.const 464)))
            (local.set $ext (v128.load (i32.const 480)))

            (local.set $sunT
              (if (result v128) (i32.and (f64.ge (local.get $y) (local.get $airM)) (local.get $szPos))
                (then (f32x4.splat (f32.const 1.0)))
                (else (call $sample1D (local.get $trans1D) (local.get $transH) (f64.mul (local.get $y) (local.get $invAirM))))
              )
            )
            (local.set $msLut (call $sample1D (local.get $ms1D) (local.get $msH) (f64.mul (local.get $y) (local.get $invAirM))))
            (local.set $integ (call $stepInteg4 (local.get $ext) (local.get $dtV)))
            (local.set $st (v128.load (i32.const 496)))
            (local.set $accInteg (f32x4.mul (local.get $acc) (local.get $integ)))
            (local.set $sunLit (f32x4.mul (local.get $vStar) (local.get $sunT)))

            (local.set $vecRay (f32x4.add (local.get $vecRay) (f32x4.mul (local.get $accInteg) (f32x4.mul (local.get $rs) (local.get $sunLit)))))
            (local.set $vecMie (f32x4.add (local.get $vecMie) (f32x4.mul (local.get $accInteg) (f32x4.mul (f32x4.splat (local.get $msVal)) (local.get $sunLit)))))
            (local.set $vecOth (f32x4.add (local.get $vecOth) (f32x4.mul (local.get $accInteg) (f32x4.add (f32x4.mul (local.get $scat) (local.get $msLut)) (f32x4.mul (local.get $vNight) (local.get $ext))))))
            (local.set $acc (f32x4.mul (local.get $acc) (local.get $st)))

            (local.set $s (i32.add (local.get $s) (i32.const 1)))
            (br_if $S (i32.lt_s (local.get $s) (local.get $steps)))
          )

          (local.set $transAvg (f32.div (f32.add (f32.add (f32x4.extract_lane 0 (local.get $acc)) (f32x4.extract_lane 1 (local.get $acc))) (f32x4.extract_lane 2 (local.get $acc))) (f32.const 3.0)))

          (local.set $i (i32.const 0))
          (loop $I
            (local.set $azOff (i32.add (local.get $azPtr) (i32.shl (local.get $i) (i32.const 4))))
            (local.set $dx (f64.mul (f64.load offset=0 (local.get $azOff)) (local.get $cosEl)))
            (local.set $dy (f64.mul (f64.load offset=8 (local.get $azOff)) (local.get $cosEl)))
            (local.set $mu (call $clamp (f64.add (f64.add (f64.mul (local.get $dx) (local.get $sx)) (f64.mul (local.get $dy) (local.get $sy))) (f64.mul (local.get $dz) (local.get $sz))) (f64.const -1.0) (f64.const 1.0)))
            (local.set $denom (f64.add (f64.const 1.0) (f64.mul (local.get $mu) (local.get $mu))))
            (local.set $prV (f32x4.splat (f32.demote_f64 (f64.mul (f64.const 0.05968310365946075) (local.get $denom)))))
            (local.set $mu (f64.max (f64.sub (f64.add (f64.const 1.0) (local.get $g2)) (f64.mul (f64.mul (f64.const 2.0) (local.get $g)) (local.get $mu))) (f64.const 1e-4)))
            (local.set $pmV (f32x4.mul (local.get $prV) (f32x4.splat (f32.demote_f64 (f64.div (f64.mul (f64.const 2.0) (local.get $cMieC)) (f64.mul (local.get $mu) (f64.sqrt (local.get $mu))))))))
            (v128.store (local.get $out)
              (f32x4.replace_lane 3
                (f32x4.add (local.get $vecOth) (f32x4.add (f32x4.mul (local.get $vecRay) (local.get $prV)) (f32x4.mul (local.get $vecMie) (local.get $pmV))))
                (local.get $transAvg)
              )
            )
            (local.set $out (i32.add (local.get $out) (i32.const 16)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $I (i32.lt_s (local.get $i) (local.get $w)))
          )
        )
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $J (i32.lt_s (local.get $j) (local.get $h)))
    )
  )
)

;; Zero-import <= 4,096 B WAT/WASM kernel for @arcward/render `noctilucent-clouds`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, static memory only, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..191    paramsF64[24] :
;;     0:width, 1:height, 2:rawSx, 3:rawSy, 4:rawSz, 5:yaw, 6:pitch, 7:fovRad,
;;     8:timeS, 9:density, 10:seedPhase, 11:starR, 12:starG, 13:starB,
;;     14:minElev, 15:maxElev, 16:minSunElev, 17:maxSunElev, 18:halfAz, 19:maxHdr,
;;     20:minDensity, 21:activeFlag, 22:wreckedOrCylinderSkip, 23:reducedMotion
;;   256..367  outF32[28] (112 B packed uniform block)
;;   400..407  outStrengthF64[1]

(module
  (memory (export "mem") 1 1)

  (func $is_finite (param $v f64) (result i32)
    (i32.and
      (f64.eq (local.get $v) (local.get $v))
      (f64.ne (f64.abs (local.get $v)) (f64.const inf)))
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.le (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.ge (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $v)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $edge1) (local.get $edge0))
      (then (return (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $edge1)))))
    )
    (local.set $t (call $clamp (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0))) (f64.const 0.0) (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $n)))))
    (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $sin_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (f64.mul (local.get $r)
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r2)
          (f64.add (f64.const -0.16666666666666666)
            (f64.mul (local.get $r2)
              (f64.add (f64.const 0.008333333333333333)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const -0.0001984126984126984)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const 0.0000027557319223985893)
                        (f64.mul (local.get $r2) (f64.const -2.505210838544172e-8))))))))))))
  )

  (func $cos_poly (param $r f64) (result f64)
    (local $r2 f64)
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (f64.add (f64.const 1.0)
      (f64.mul (local.get $r2)
        (f64.add (f64.const -0.5)
          (f64.mul (local.get $r2)
            (f64.add (f64.const 0.041666666666666664)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.001388888888888889)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 0.0000248015873015873)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -2.7557319223985893e-7)
                          (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9)))))))))))))
  )

  (func $trig (param $x f64) (param $isCos i32) (result f64)
    (local $kf f64) (local $r f64) (local $adjQ i32) (local $val f64)
    (if (i32.or (i32.eqz (call $is_finite (local.get $x))) (f64.ge (f64.abs (local.get $x)) (f64.const 1e9)))
      (then (return (f64.const 0.0))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.570796012878418)))
          (f64.mul (local.get $kf) (f64.const 3.139164164167596e-7)))
        (f64.mul (local.get $kf) (f64.const 6.223372171896613e-14))))
    (local.set $adjQ (i32.and (i32.add (i32.trunc_f64_s (local.get $kf)) (local.get $isCos)) (i32.const 3)))
    (local.set $val
      (if (result f64) (i32.and (local.get $adjQ) (i32.const 1))
        (then (call $cos_poly (local.get $r)))
        (else (call $sin_poly (local.get $r)))))
    (if (result f64) (i32.ge_s (local.get $adjQ) (i32.const 2))
      (then (f64.neg (local.get $val)))
      (else (local.get $val)))
  )

  (func $atan_poly (param $z f64) (result f64)
    (local $z2 f64)
    (local.set $z2 (f64.mul (local.get $z) (local.get $z)))
    (f64.mul (local.get $z)
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $z2)
          (f64.add (f64.const -0.3333333333333333)
            (f64.mul (local.get $z2)
              (f64.add (f64.const 0.2)
                (f64.mul (local.get $z2)
                  (f64.add (f64.const -0.14285714285714285)
                    (f64.mul (local.get $z2)
                      (f64.add (f64.const 0.1111111111111111)
                        (f64.mul (local.get $z2)
                          (f64.add (f64.const -0.09090909090909091)
                            (f64.mul (local.get $z2)
                              (f64.add (f64.const 0.07692307692307693)
                                (f64.mul (local.get $z2)
                                  (f64.add (f64.const -0.06666666666666667)
                                    (f64.mul (local.get $z2)
                                      (f64.add (f64.const 0.058823529411764705)
                                        (f64.mul (local.get $z2) (f64.const -0.05263157894736842))))))))))))))))))))
  )

  (func $atan_pos (param $x f64) (result f64)
    (if (f64.le (local.get $x) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $x) (f64.const 1.0))
      (then
        (return (f64.sub (f64.const 1.5707963267948966) (call $atan_pos (f64.div (f64.const 1.0) (local.get $x)))))
      )
    )
    (if (f64.gt (local.get $x) (f64.const 0.41421356237309503))
      (then
        (return
          (f64.add (f64.const 0.7853981633974483)
            (call $atan_poly
              (f64.div (f64.sub (local.get $x) (f64.const 1.0)) (f64.add (local.get $x) (f64.const 1.0))))))
      )
    )
    (call $atan_poly (local.get $x))
  )

  (func $asin_half (param $x f64) (result f64)
    (local $x2 f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul (local.get $x)
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $x2)
          (f64.add (f64.const 0.16666666666666666)
            (f64.mul (local.get $x2)
              (f64.add (f64.const 0.075)
                (f64.mul (local.get $x2)
                  (f64.add (f64.const 0.044642857142857144)
                    (f64.mul (local.get $x2)
                      (f64.add (f64.const 0.030381944444444444)
                        (f64.mul (local.get $x2)
                          (f64.add (f64.const 0.022372159090909092)
                            (f64.mul (local.get $x2)
                              (f64.add (f64.const 0.017352764423076924)
                                (f64.mul (local.get $x2) (f64.const 0.01396484375))))))))))))))))
  )

  (func $asin (param $x f64) (result f64)
    (local $ax f64) (local $res f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.gt (local.get $ax) (f64.const 0.5))
      (then
        (local.set $res
          (f64.sub (f64.const 1.5707963267948966)
            (f64.mul (f64.const 2.0)
              (call $asin_half
                (f64.sqrt (f64.max (f64.const 0.0) (f64.mul (f64.const 0.5) (f64.sub (f64.const 1.0) (local.get $ax)))))))))
      )
      (else
        (local.set $res (call $asin_half (local.get $ax)))
      )
    )
    (if (result f64) (f64.lt (local.get $x) (f64.const 0.0))
      (then (f64.neg (local.get $res)))
      (else (local.get $res)))
  )

  ;; Skip code return:
  ;;   0=ok, 2=inactive, 3=vacuum, 4=wrecked, 5=cylinder, 6=daylight, 7=deep-night, 8=away-from-solar-horizon, 9=zero-viewport
  (func (export "packNoctilucent") (result i32)
    (local $w f64) (local $h f64)
    (local $rawSx f64) (local $rawSy f64) (local $rawSz f64)
    (local $sLen f64) (local $sx f64) (local $sy f64) (local $sz f64)
    (local $sunElevRad f64)
    (local $density f64) (local $minDensity f64)
    (local $minSunElev f64) (local $maxSunElev f64)
    (local $minElev f64) (local $maxElev f64)
    (local $activeFlag f64) (local $wreckCyl f64)
    (local $horizSunLen f64) (local $sunHorizX f64) (local $sunHorizY f64)
    (local $sunRightX f64) (local $sunRightY f64)
    (local $yaw f64) (local $pitch f64) (local $fovRad f64)
    (local $cy f64) (local $syaw f64) (local $cp f64) (local $sp f64)
    (local $fx f64) (local $fy f64) (local $fz f64)
    (local $ux f64) (local $uy f64) (local $uz f64)
    (local $aspect f64) (local $tanHalfFov f64) (local $halfDiagFov f64)
    (local $ribbonMidElev f64) (local $midCos f64) (local $midSin f64) (local $midDot f64) (local $minDot f64)
    (local $fadeFromDay f64) (local $fadeToNight f64) (local $densityGain f64) (local $strength f64)
    (local $twilightWarmth f64) (local $animTimeS f64) (local $timeS f64) (local $reduced f64)
    (local $invTanHalfFov f64) (local $invTanHalfFovAspect f64)

    (f64.store (i32.const 400) (f64.const 0.0))
    (local.set $w (f64.load (i32.const 0)))
    (local.set $h (f64.load (i32.const 8)))
    (if (i32.or (i32.eqz (f64.gt (local.get $w) (f64.const 0.0))) (i32.eqz (f64.gt (local.get $h) (f64.const 0.0))))
      (then (return (i32.const 9))))

    (local.set $rawSx (f64.load (i32.const 16)))
    (local.set $rawSy (f64.load (i32.const 24)))
    (local.set $rawSz (f64.load (i32.const 32)))
    (local.set $sLen
      (f64.sqrt
        (f64.add
          (f64.add (f64.mul (local.get $rawSx) (local.get $rawSx)) (f64.mul (local.get $rawSy) (local.get $rawSy)))
          (f64.mul (local.get $rawSz) (local.get $rawSz)))))
    (if (i32.or (i32.eqz (call $is_finite (local.get $sLen))) (f64.le (local.get $sLen) (f64.const 1e-5)))
      (then (return (i32.const 7))))

    (local.set $sx (f64.div (local.get $rawSx) (local.get $sLen)))
    (local.set $sy (f64.div (local.get $rawSy) (local.get $sLen)))
    (local.set $sz (call $clamp (f64.div (local.get $rawSz) (local.get $sLen)) (f64.const -1.0) (f64.const 1.0)))
    (local.set $sunElevRad (call $asin (local.get $sz)))

    (local.set $activeFlag (f64.load (i32.const 168)))
    (if (f64.eq (local.get $activeFlag) (f64.const 0.0)) (then (return (i32.const 2))))
    (local.set $wreckCyl (f64.load (i32.const 176)))
    (if (f64.eq (local.get $wreckCyl) (f64.const 4.0)) (then (return (i32.const 4))))
    (local.set $density (f64.load (i32.const 72)))
    (local.set $minDensity (f64.load (i32.const 160)))
    (if (i32.or (i32.eqz (call $is_finite (local.get $density))) (f64.le (local.get $density) (local.get $minDensity)))
      (then (return (i32.const 3))))
    (if (f64.eq (local.get $wreckCyl) (f64.const 5.0)) (then (return (i32.const 5))))

    (local.set $minSunElev (f64.load (i32.const 128)))
    (local.set $maxSunElev (f64.load (i32.const 136)))
    (if (i32.eqz (call $is_finite (local.get $sunElevRad))) (then (return (i32.const 7))))
    (if (f64.gt (local.get $sunElevRad) (local.get $maxSunElev)) (then (return (i32.const 6))))
    (if (f64.lt (local.get $sunElevRad) (local.get $minSunElev)) (then (return (i32.const 7))))

    (local.set $horizSunLen
      (f64.sqrt (f64.add (f64.mul (local.get $sx) (local.get $sx)) (f64.mul (local.get $sy) (local.get $sy)))))
    (if (f64.le (local.get $horizSunLen) (f64.const 1e-4)) (then (return (i32.const 7))))

    (local.set $sunHorizX (f64.div (local.get $sx) (local.get $horizSunLen)))
    (local.set $sunHorizY (f64.div (local.get $sy) (local.get $horizSunLen)))
    (local.set $sunRightX (f64.neg (local.get $sunHorizY)))
    (local.set $sunRightY (local.get $sunHorizX))

    (local.set $yaw (f64.load (i32.const 40)))
    (local.set $yaw (select (local.get $yaw) (f64.const 0.0) (call $is_finite (local.get $yaw))))
    (local.set $pitch (f64.load (i32.const 48)))
    (local.set $pitch
      (if (result f64) (call $is_finite (local.get $pitch))
        (then (call $clamp (local.get $pitch) (f64.const -1.55) (f64.const 1.55)))
        (else (f64.const 0.0))))
    (local.set $fovRad (f64.load (i32.const 56)))
    (local.set $fovRad
      (if (result f64) (call $is_finite (local.get $fovRad))
        (then (call $clamp (local.get $fovRad) (f64.const 0.25) (f64.const 2.4)))
        (else (f64.const 1.1))))

    (local.set $cy (call $trig (local.get $yaw) (i32.const 1)))
    (local.set $syaw (call $trig (local.get $yaw) (i32.const 0)))
    (local.set $cp (call $trig (local.get $pitch) (i32.const 1)))
    (local.set $sp (call $trig (local.get $pitch) (i32.const 0)))

    (local.set $fx (f64.mul (local.get $cp) (local.get $cy)))
    (local.set $fy (f64.mul (local.get $cp) (local.get $syaw)))
    (local.set $fz (local.get $sp))
    (local.set $ux (f64.mul (f64.neg (local.get $sp)) (local.get $cy)))
    (local.set $uy (f64.mul (f64.neg (local.get $sp)) (local.get $syaw)))
    (local.set $uz (local.get $cp))

    (local.set $aspect (f64.div (local.get $w) (local.get $h)))
    (local.set $tanHalfFov
      (f64.div
        (call $trig (f64.mul (local.get $fovRad) (f64.const 0.5)) (i32.const 0))
        (call $trig (f64.mul (local.get $fovRad) (f64.const 0.5)) (i32.const 1))))
    (local.set $halfDiagFov
      (call $atan_pos
        (f64.mul (local.get $tanHalfFov)
          (f64.sqrt (f64.add (f64.mul (local.get $aspect) (local.get $aspect)) (f64.const 1.0))))))

    (local.set $minElev (f64.load (i32.const 112)))
    (local.set $maxElev (f64.load (i32.const 120)))
    (local.set $ribbonMidElev (f64.mul (f64.const 0.5) (f64.add (local.get $minElev) (local.get $maxElev))))
    (local.set $midCos (call $trig (local.get $ribbonMidElev) (i32.const 1)))
    (local.set $midSin (call $trig (local.get $ribbonMidElev) (i32.const 0)))
    (local.set $midDot
      (f64.add
        (f64.add (f64.mul (local.get $fx) (f64.mul (local.get $sunHorizX) (local.get $midCos)))
                 (f64.mul (local.get $fy) (f64.mul (local.get $sunHorizY) (local.get $midCos))))
        (f64.mul (local.get $fz) (local.get $midSin))))
    (local.set $minDot
      (call $trig (f64.min (f64.const 3.141592653589793) (f64.add (f64.const 1.24) (local.get $halfDiagFov))) (i32.const 1)))

    (if (i32.or
          (f64.lt (local.get $midDot) (local.get $minDot))
          (i32.or
            (f64.lt (local.get $pitch) (f64.sub (f64.sub (local.get $minElev) (local.get $halfDiagFov)) (f64.const 0.04)))
            (f64.gt (local.get $pitch) (f64.add (f64.add (local.get $maxElev) (local.get $halfDiagFov)) (f64.const 0.04)))))
      (then (return (i32.const 8))))

    (local.set $fadeFromDay
      (f64.sub (f64.const 1.0) (call $smoothstep (f64.const -0.125) (local.get $maxSunElev) (local.get $sunElevRad))))
    (local.set $fadeToNight
      (call $smoothstep (local.get $minSunElev) (f64.const -0.225) (local.get $sunElevRad)))
    (local.set $densityGain
      (call $smoothstep (local.get $minDensity) (f64.const 0.35) (local.get $density)))
    (local.set $strength
      (call $clamp (f64.mul (f64.mul (local.get $fadeFromDay) (local.get $fadeToNight)) (local.get $densityGain)) (f64.const 0.0) (f64.const 1.0)))
    (if (f64.le (local.get $strength) (f64.const 0.005))
      (then
        (return (select (i32.const 6) (i32.const 7) (f64.gt (local.get $sunElevRad) (f64.const -0.18))))))

    (local.set $twilightWarmth
      (call $clamp
        (f64.div (f64.sub (local.get $sunElevRad) (local.get $minSunElev)) (f64.sub (local.get $maxSunElev) (local.get $minSunElev)))
        (f64.const 0.0) (f64.const 1.0)))

    (local.set $timeS (f64.load (i32.const 64)))
    (local.set $reduced (f64.load (i32.const 184)))
    (local.set $animTimeS
      (if (result f64) (i32.or (f64.ne (local.get $reduced) (f64.const 0.0)) (i32.eqz (call $is_finite (local.get $timeS))))
        (then (f64.const 0.0))
        (else (call $floor_mod (local.get $timeS) (f64.const 3600.0)))))

    (local.set $invTanHalfFov (f64.div (f64.const 1.0) (local.get $tanHalfFov)))
    (local.set $invTanHalfFovAspect (f64.div (local.get $invTanHalfFov) (local.get $aspect)))

    ;; vec4[0..6] (28 floats at 256)
    (f32.store (i32.const 256) (f32.demote_f64 (local.get $fx)))
    (f32.store (i32.const 260) (f32.demote_f64 (local.get $fy)))
    (f32.store (i32.const 264) (f32.demote_f64 (local.get $fz)))
    (f32.store (i32.const 268) (f32.demote_f64 (local.get $invTanHalfFov)))
    (f32.store (i32.const 272) (f32.demote_f64 (f64.neg (local.get $syaw))))
    (f32.store (i32.const 276) (f32.demote_f64 (local.get $cy)))
    (f32.store (i32.const 280) (f32.const 0.0))
    (f32.store (i32.const 284) (f32.demote_f64 (local.get $invTanHalfFovAspect)))
    (f32.store (i32.const 288) (f32.demote_f64 (local.get $ux)))
    (f32.store (i32.const 292) (f32.demote_f64 (local.get $uy)))
    (f32.store (i32.const 296) (f32.demote_f64 (local.get $uz)))
    (f32.store (i32.const 300) (f32.demote_f64 (local.get $aspect)))
    (f32.store (i32.const 304) (f32.demote_f64 (local.get $sunHorizX)))
    (f32.store (i32.const 308) (f32.demote_f64 (local.get $sunHorizY)))
    (f32.store (i32.const 312) (f32.demote_f64 (local.get $sunRightX)))
    (f32.store (i32.const 316) (f32.demote_f64 (local.get $sunRightY)))
    (f32.store (i32.const 320) (f32.demote_f64 (local.get $strength)))
    (f32.store (i32.const 324) (f32.demote_f64 (local.get $animTimeS)))
    (f32.store (i32.const 328) (f32.demote_f64 (f64.load (i32.const 152))))
    (f32.store (i32.const 332) (f32.demote_f64 (f64.load (i32.const 80))))
    (f32.store (i32.const 336) (f32.demote_f64 (f64.load (i32.const 88))))
    (f32.store (i32.const 340) (f32.demote_f64 (f64.load (i32.const 96))))
    (f32.store (i32.const 344) (f32.demote_f64 (f64.load (i32.const 104))))
    (f32.store (i32.const 348) (f32.demote_f64 (local.get $twilightWarmth)))
    (f32.store (i32.const 352) (f32.demote_f64 (f64.load (i32.const 144))))
    (f32.store (i32.const 356) (f32.demote_f64 (local.get $minElev)))
    (f32.store (i32.const 360) (f32.demote_f64 (local.get $maxElev)))
    (f32.store (i32.const 364) (f32.demote_f64 (local.get $sunElevRad)))

    (f64.store (i32.const 400) (local.get $strength))
    (i32.const 0)
  )
)

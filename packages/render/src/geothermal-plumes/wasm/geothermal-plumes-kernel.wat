;; Synchronous zero-import static-memory WAT/WASM placement kernel for GeothermalPlumesPass (#736).
;; Single static 64 KiB page (0 memory.grow). Layout:
;;   0..127     : paramsF64[16]
;;                [0]=C, [1]=actualCellS, [2]=halfSafeW, [3]=camTs0, [4]=camS, [5]=camU, [6]=camH,
;;                [7]=maxDist, [8]=fadeStart, [9]=maxDistSq, [10]=fwdS, [11]=fwdU, [12]=coneCos,
;;                [13]=safeTime, [14]=dNorm
;;   128..159   : paramsI32[8] ([0]=seedU32, [1]=pairs)
;;   160..223   : candF64[8]   ([0]=vTs0, [1]=vS, [2]=ventU, [3]=vDs, [4]=vDu, [5]=horizSq)
;;   256..33023 : outInstances f32[1024 * 8]
(module
  (memory (export "mem") 1)

  (func $clamp01 (param $v f64) (result f64)
    (if (f64.ne (local.get $v) (local.get $v))
      (then (return (f64.const 0)))
    )
    (if (f64.le (local.get $v) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.ge (local.get $v) (f64.const 1))
      (then (return (f64.const 1)))
    )
    (local.get $v)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $edge1) (local.get $edge0))
      (then
        (return (select (f64.const 1) (f64.const 0) (f64.ge (local.get $x) (local.get $edge1))))
      )
    )
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
      )
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  ;; Truncated float remainder matching JS `a % b`.
  (func $fmod (param $a f64) (param $b f64) (result f64)
    (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $b))) (local.get $b)))
  )

  ;; Exact IEEE-754 floorMod matching JS `detFloorMod`.
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $m f64)
    (local $w f64)
    (local.set $m (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $m) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $m) (f64.const 0))
      (then
        (local.set $w (f64.add (local.get $m) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $w))
      )
    )
    (local.get $m)
  )

  (func $hashU32 (param $xIn i32) (result i32)
    (local $x i32)
    (local.set $x (local.get $xIn))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashVentCell (param $seedU32 i32) (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedU32) (i32.mul (local.get $cs) (i32.const 0x9e3779b1)))
          (i32.mul (local.get $cu) (i32.const 0x85ebca77))
        )
        (i32.mul (local.get $salt) (i32.const 0xc2b2ae3d))
      )
    )
  )

  (func $hashToUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 0x1p-24)
    )
  )

  ;; Cody-Waite octant-reduced trig matching TS `detTrig` bit-for-bit.
  (func $trig (param $x f64) (param $needCos i32) (result f64)
    (local $qf f64)
    (local $r f64)
    (local $r2 f64)
    (local $idx i32)
    (local $sign f64)
    (local $poly f64)
    (local.set $qf (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $qf) (f64.const 1.5707963267341256))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 6.077100506301006e-11))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 2.0222662487959506e-21))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $idx
      (i32.and
        (i32.add (i32.wrap_i64 (i64.trunc_f64_s (local.get $qf))) (local.get $needCos))
        (i32.const 3)
      )
    )
    (local.set $sign (select (f64.const -1.0) (f64.const 1.0) (i32.ge_s (local.get $idx) (i32.const 2))))

    (if (result f64) (i32.and (local.get $idx) (i32.const 1))
      (then
        (local.set $poly (f64.const 2.08767569878681e-9))
        (local.set $poly (f64.add (f64.const -2.755731922398589e-7) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.5) (f64.mul (local.get $r2) (local.get $poly))))
        (f64.mul (local.get $sign) (f64.add (f64.const 1.0) (f64.mul (local.get $r2) (local.get $poly))))
      )
      (else
        (local.set $poly (f64.const 1.6059043836821613e-10))
        (local.set $poly (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -1.984126984126984e-4) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2) (local.get $poly))))
        (local.set $poly (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2) (local.get $poly))))
        (f64.mul (local.get $sign) (f64.add (local.get $r) (f64.mul (local.get $r) (f64.mul (local.get $r2) (local.get $poly)))))
      )
    )
  )

  (func $is_strip_win (param $sNorm f64) (param $pairsF f64) (result i32)
    (f64.ge
      (call $floor_mod
        (f64.mul (call $floor_mod (local.get $sNorm) (f64.const 1)) (local.get $pairsF))
        (f64.const 1)
      )
      (f64.const 0.5)
    )
  )

  (func $is_window (param $worldS f64) (param $c f64) (param $pairsF f64) (param $dNorm f64) (result i32)
    (local $sNorm f64)
    (local.set $sNorm (f64.div (call $floor_mod (local.get $worldS) (local.get $c)) (local.get $c)))
    (if (call $is_strip_win (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.add (local.get $sNorm) (local.get $dNorm)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.sub (local.get $sNorm) (local.get $dNorm)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (i32.const 0)
  )

  ;; Exact deltaAlong(camTs0, camS, vTs0, vS, C) for finite inputs.
  (func $delta_along (param $camTs0 f64) (param $camS f64) (param $vTs0 f64) (param $vS f64) (param $c f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $halfCirc f64)
    (local $dt f64)
    (local $d f64)
    (local.set $tiles (f64.div (local.get $c) (f64.const 64)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (call $fmod (f64.sub (local.get $vTs0) (local.get $camTs0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $halfCirc (f64.mul (local.get $c) (f64.const 0.5)))
    (local.set $d
      (call $fmod
        (f64.add (f64.mul (local.get $dt) (f64.const 64)) (f64.sub (local.get $vS) (local.get $camS)))
        (local.get $c)
      )
    )
    (if (f64.gt (local.get $d) (local.get $halfCirc))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfCirc)))
          (then (local.set $d (f64.add (local.get $d) (local.get $c))))
        )
      )
    )
    (local.get $d)
  )

  ;; Evaluates vent cell eligibility: spawn gate, Option B window, maxDistSq, and cone frustum.
  ;; Writes candF64[0..5] and returns 1 when ground sampling should run, else 0.
  (func (export "evalVent") (param $cs i32) (param $cu i32) (result i32)
    (local $seedU32 i32)
    (local $pairs i32)
    (local $c f64)
    (local $actualCellS f64)
    (local $jx f64)
    (local $jy f64)
    (local $ventS f64)
    (local $ventU f64)
    (local $vTs0 f64)
    (local $vS f64)
    (local $vDs f64)
    (local $vDu f64)
    (local $horizSq f64)

    (local.set $seedU32 (i32.load (i32.const 128)))
    (if (f64.ge (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 23))) (f64.const 0.26))
      (then (return (i32.const 0)))
    )

    (local.set $c (f64.load (i32.const 0)))
    (local.set $actualCellS (f64.load (i32.const 8)))
    (local.set $jx (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 41))))
    (local.set $jy (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 59))))

    (local.set $ventS
      (call $floor_mod
        (f64.mul
          (f64.add (f64.add (f64.convert_i32_s (local.get $cs)) (f64.const 0.15)) (f64.mul (local.get $jx) (f64.const 0.7)))
          (local.get $actualCellS)
        )
        (local.get $c)
      )
    )
    (local.set $ventU
      (f64.mul
        (f64.add (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.15)) (f64.mul (local.get $jy) (f64.const 0.7)))
        (f64.const 768)
      )
    )
    (if (f64.gt (f64.abs (local.get $ventU)) (f64.load (i32.const 16)))
      (then (return (i32.const 0)))
    )

    (local.set $pairs (i32.load (i32.const 132)))
    (if (i32.gt_s (local.get $pairs) (i32.const 0))
      (then
        (if (call $is_window (local.get $ventS) (local.get $c) (f64.convert_i32_s (local.get $pairs)) (f64.load (i32.const 112)))
          (then (return (i32.const 0)))
        )
      )
    )

    (local.set $vTs0 (f64.floor (f64.div (local.get $ventS) (f64.const 64))))
    (local.set $vS (f64.sub (local.get $ventS) (f64.mul (local.get $vTs0) (f64.const 64))))
    (local.set $vDs (call $delta_along (f64.load (i32.const 24)) (f64.load (i32.const 32)) (local.get $vTs0) (local.get $vS) (local.get $c)))
    (local.set $vDu (f64.sub (local.get $ventU) (f64.load (i32.const 40))))
    (local.set $horizSq
      (f64.add (f64.mul (local.get $vDs) (local.get $vDs)) (f64.mul (local.get $vDu) (local.get $vDu)))
    )
    (if (f64.gt (local.get $horizSq) (f64.load (i32.const 72)))
      (then (return (i32.const 0)))
    )

    (if (f64.gt (local.get $horizSq) (f64.const 14400))
      (then
        (if
          (f64.lt
            (f64.div
              (f64.add (f64.mul (local.get $vDs) (f64.load (i32.const 80))) (f64.mul (local.get $vDu) (f64.load (i32.const 88))))
              (f64.sqrt (local.get $horizSq))
            )
            (f64.load (i32.const 96))
          )
          (then (return (i32.const 0)))
        )
      )
    )

    (f64.store (i32.const 160) (local.get $vTs0))
    (f64.store (i32.const 168) (local.get $vS))
    (f64.store (i32.const 176) (local.get $ventU))
    (f64.store (i32.const 184) (local.get $vDs))
    (f64.store (i32.const 192) (local.get $vDu))
    (f64.store (i32.const 200) (local.get $horizSq))
    (i32.const 1)
  )

  ;; Generates and packs 6..9 buoyant steam puffs for a surviving vent cell into outInstances.
  (func (export "emitPlume")
    (param $count i32)
    (param $maxPuffs i32)
    (param $cs i32)
    (param $cu i32)
    (param $groundH f64)
    (result i32)
    (local $seedU32 i32)
    (local $vDs f64)
    (local $vDu f64)
    (local $horizSq f64)
    (local $dhBase f64)
    (local $dist3dSq f64)
    (local $distFade f64)
    (local $isVolcanic i32)
    (local $plumeHeightM f64)
    (local $puffCount i32)
    (local $driftYaw f64)
    (local $driftCos f64)
    (local $driftSin f64)
    (local $riseRate f64)
    (local $ventPhase f64)
    (local $safeTime f64)
    (local $p i32)
    (local $baseFrac f64)
    (local $age f64)
    (local $riseH f64)
    (local $driftDist f64)
    (local $swirlSeed f64)
    (local $lateralWiggle f64)
    (local $ageAlpha f64)
    (local $opacity f64)
    (local $outBase i32)

    (local.set $vDs (f64.load (i32.const 184)))
    (local.set $vDu (f64.load (i32.const 192)))
    (local.set $horizSq (f64.load (i32.const 200)))
    (local.set $dhBase (f64.sub (local.get $groundH) (f64.load (i32.const 48))))
    (local.set $dist3dSq (f64.add (local.get $horizSq) (f64.mul (local.get $dhBase) (local.get $dhBase))))
    (if (f64.gt (local.get $dist3dSq) (f64.load (i32.const 72)))
      (then (return (local.get $count)))
    )

    (local.set $distFade
      (f64.sub (f64.const 1) (call $smoothstep (f64.load (i32.const 64)) (f64.load (i32.const 56)) (f64.sqrt (local.get $dist3dSq))))
    )
    (if (f64.le (local.get $distFade) (f64.const 0.015))
      (then (return (local.get $count)))
    )

    (local.set $seedU32 (i32.load (i32.const 128)))
    (local.set $isVolcanic (f64.ge (local.get $groundH) (f64.const 80)))
    (local.set $plumeHeightM
      (f64.add
        (select (f64.const 58) (f64.const 34) (local.get $isVolcanic))
        (f64.mul (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 73))) (f64.const 38))
      )
    )
    (local.set $puffCount
      (i32.add
        (i32.const 6)
        (i32.rem_u (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 89)) (i32.const 4))
      )
    )
    (local.set $driftYaw
      (f64.mul (f64.mul (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 101))) (f64.const 3.141592653589793)) (f64.const 2))
    )
    (local.set $driftCos (call $trig (local.get $driftYaw) (i32.const 1)))
    (local.set $driftSin (call $trig (local.get $driftYaw) (i32.const 0)))
    (local.set $riseRate
      (f64.add (f64.const 0.065) (f64.mul (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 113))) (f64.const 0.045)))
    )
    (local.set $ventPhase
      (call $hashToUnit (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 131)))
    )
    (local.set $safeTime (f64.load (i32.const 104)))

    (local.set $p (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $p) (local.get $puffCount)))
        (br_if $done (i32.ge_s (local.get $count) (local.get $maxPuffs)))

        (local.set $baseFrac (f64.div (f64.convert_i32_s (local.get $p)) (f64.convert_i32_s (local.get $puffCount))))
        (local.set $age
          (call $fmod
            (f64.add (f64.add (local.get $baseFrac) (local.get $ventPhase)) (f64.mul (local.get $safeTime) (local.get $riseRate)))
            (f64.const 1)
          )
        )
        (local.set $ageAlpha
          (f64.mul
            (call $smoothstep (f64.const 0) (f64.const 0.14) (local.get $age))
            (f64.sub (f64.const 1) (call $smoothstep (f64.const 0.58) (f64.const 1) (local.get $age)))
          )
        )
        (local.set $opacity
          (f64.mul
            (f64.mul (local.get $ageAlpha) (local.get $distFade))
            (select (f64.const 0.56) (f64.const 0.44) (local.get $isVolcanic))
          )
        )

        (if (f64.gt (local.get $opacity) (f64.const 0.015))
          (then
            (local.set $riseH (f64.add (f64.const 2) (f64.mul (local.get $age) (local.get $plumeHeightM))))
            (local.set $driftDist
              (f64.mul
                (f64.mul (local.get $age) (local.get $age))
                (select (f64.const 26) (f64.const 16) (local.get $isVolcanic))
              )
            )
            (local.set $swirlSeed
              (call $hashToUnit
                (call $hashVentCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.add (i32.const 151) (i32.mul (local.get $p) (i32.const 17))))
              )
            )
            (local.set $lateralWiggle
              (f64.mul
                (call $trig
                  (f64.add
                    (f64.mul (f64.mul (local.get $age) (f64.const 3.141592653589793)) (f64.const 2))
                    (f64.mul (local.get $swirlSeed) (f64.const 6.2831853))
                  )
                  (i32.const 0)
                )
                (f64.add (f64.const 2.5) (f64.mul (local.get $age) (f64.const 4.5)))
              )
            )

            (local.set $outBase (i32.add (i32.const 256) (i32.shl (local.get $count) (i32.const 5))))
            (f32.store (local.get $outBase)
              (f32.demote_f64
                (f64.sub
                  (f64.add (local.get $vDs) (f64.mul (local.get $driftCos) (local.get $driftDist)))
                  (f64.mul (local.get $driftSin) (local.get $lateralWiggle))
                )
              )
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 4))
              (f32.demote_f64
                (f64.add
                  (f64.add (local.get $vDu) (f64.mul (local.get $driftSin) (local.get $driftDist)))
                  (f64.mul (local.get $driftCos) (local.get $lateralWiggle))
                )
              )
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 8))
              (f32.demote_f64 (f64.add (local.get $groundH) (local.get $riseH)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 12))
              (f32.demote_f64
                (f64.add
                  (select (f64.const 5.2) (f64.const 3.8) (local.get $isVolcanic))
                  (f64.mul (local.get $age) (select (f64.const 15.5) (f64.const 10.5) (local.get $isVolcanic)))
                )
              )
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 16)) (f32.demote_f64 (local.get $opacity)))
            (f32.store (i32.add (local.get $outBase) (i32.const 20)) (f32.demote_f64 (local.get $age)))
            (f32.store (i32.add (local.get $outBase) (i32.const 24)) (f32.demote_f64 (local.get $swirlSeed)))
            (f32.store (i32.add (local.get $outBase) (i32.const 28))
              (f32.demote_f64
                (f64.add
                  (f64.mul (local.get $swirlSeed) (f64.const 6.2831853))
                  (f64.mul (local.get $age) (select (f64.const 1.4) (f64.const -1.4) (f64.gt (local.get $swirlSeed) (f64.const 0.5))))
                )
              )
            )
            (local.set $count (i32.add (local.get $count) (i32.const 1)))
          )
        )

        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop)
      )
    )

    (local.get $count)
  )
)

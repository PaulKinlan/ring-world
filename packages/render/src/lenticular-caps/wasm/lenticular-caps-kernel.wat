;; Synchronous zero-import static-memory WAT/WASM placement kernel for LenticularCapsPass (#736, #2823).
;; Single static 64 KiB page (0 memory.grow). Layout:
;;   0..127     : paramsF64[16]
;;                [0]=circ, [1]=camS, [2]=camU, [3]=maxCeilingH, [4]=densityGain,
;;                [5]=maxU, [6]=totalCellsS, [7]=marginNorm, [8]=cellS, [9]=cellU,
;;                [10]=outBaseS, [11]=outBaseU, [12]=outCs
;;   128..191   : paramsI32[16] ([0]=seedLo, [1]=pairs, [2]=maxTiers)
;;   256..2687  : peak SoA (cap=32):
;;                256:  worldS f64[32],   512: worldU f64[32],    768: dist2 f64[32],
;;                1024: summitH f64[32],  1280: prominence f64[32], 1536: baseRadius f64[32],
;;                1792: elongation f64[32], 2048: yawAngle f64[32], 2304: phaseSeed f64[32],
;;                2560: tierCount i32[32]
;;   4096..7551 : outInstances f32[512 * 12]
(module
  (memory (export "mem") 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (local.get $v) (local.get $v))
      (then (return (local.get $lo)))
    )
    (if (f64.le (local.get $v) (local.get $lo))
      (then (return (local.get $lo)))
    )
    (if (f64.ge (local.get $v) (local.get $hi))
      (then (return (local.get $hi)))
    )
    (if (f64.eq (local.get $v) (f64.const 0))
      (then (return (f64.const 0)))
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
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0)
        (f64.const 1)
      )
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  ;; Exact IEEE-754 floorMod matching JS `detFloorMod`.
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $m f64)
    (local $w f64)
    (local.set $m
      (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n)))
    )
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

  ;; Exact match for `cellHash(ix, iz, seedLo)`.
  (func $cellHash (param $ix i32) (param $iz i32) (param $seedLo i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.add
        (i32.add
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iz) (i32.const 668265263))
        )
        (i32.mul (local.get $seedLo) (i32.const 2246822519))
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.mul
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 0x1p-32)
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

  (func $is_window (param $worldS f64) (param $circ f64) (param $pairsF f64) (param $marginNorm f64) (result i32)
    (local $sNorm f64)
    (local.set $sNorm (call $floor_mod (f64.div (local.get $worldS) (local.get $circ)) (f64.const 1)))
    (if (call $is_strip_win (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.sub (local.get $sNorm) (local.get $marginNorm)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (if (call $is_strip_win (f64.add (local.get $sNorm) (local.get $marginNorm)) (local.get $pairsF))
      (then (return (i32.const 1)))
    )
    (i32.const 0)
  )

  (func (export "isWindowStrip") (param $worldS f64) (result i32)
    (local $pairs i32)
    (local.set $pairs (i32.load (i32.const 132)))
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (call $is_window
      (local.get $worldS)
      (f64.load (i32.const 0))
      (f64.convert_i32_s (local.get $pairs))
      (f64.load (i32.const 56))
    )
  )

  ;; Prepares cell jitter and Option B window exclusion for (rawCs, cu).
  ;; Stores outBaseS@80, outBaseU@88, outCs@96; returns 1 if valid to probe, 0 if excluded.
  (func (export "prepareCell") (param $rawCs f64) (param $cu i32) (result i32)
    (local $circ f64)
    (local $totalCellsS f64)
    (local $maxU f64)
    (local $seedLo i32)
    (local $pairs i32)
    (local $cs f64)
    (local $cs32 i32)
    (local $jS f64)
    (local $jU f64)
    (local $baseS f64)
    (local $baseU f64)

    (local.set $circ (f64.load (i32.const 0)))
    (local.set $totalCellsS (f64.load (i32.const 48)))
    (local.set $maxU (f64.load (i32.const 40)))
    (local.set $seedLo (i32.load (i32.const 128)))
    (local.set $pairs (i32.load (i32.const 132)))

    (local.set $cs (call $floor_mod (local.get $rawCs) (local.get $totalCellsS)))
    (local.set $cs32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $cs))))
    (local.set $jS
      (f64.mul
        (f64.sub (call $cellHash (local.get $cs32) (local.get $cu) (i32.xor (local.get $seedLo) (i32.const 0x51a7c3d1))) (f64.const 0.5))
        (f64.mul (f64.const 640) (f64.const 0.45))
      )
    )
    (local.set $jU
      (f64.mul
        (f64.sub (call $cellHash (local.get $cs32) (local.get $cu) (i32.xor (local.get $seedLo) (i32.const 0x72b9e4f3))) (f64.const 0.5))
        (f64.mul (f64.const 640) (f64.const 0.45))
      )
    )
    (local.set $baseS
      (call $floor_mod
        (f64.add (f64.mul (f64.add (local.get $cs) (f64.const 0.5)) (f64.const 640)) (local.get $jS))
        (local.get $circ)
      )
    )
    (local.set $baseU
      (call $clamp
        (f64.add (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.5)) (f64.const 640)) (local.get $jU))
        (f64.neg (local.get $maxU))
        (local.get $maxU)
      )
    )

    (if (i32.gt_s (local.get $pairs) (i32.const 0))
      (then
        (if (call $is_window (local.get $baseS) (local.get $circ) (f64.convert_i32_s (local.get $pairs)) (f64.load (i32.const 56)))
          (then (return (i32.const 0)))
        )
      )
    )

    (f64.store (i32.const 80) (local.get $baseS))
    (f64.store (i32.const 88) (local.get $baseU))
    (f64.store (i32.const 96) (local.get $cs))
    (i32.const 1)
  )

  ;; Inserts candidate peak into top-24 distance-sorted SoA peak buffers inside WASM memory.
  (func (export "insertPeak")
    (param $count i32)
    (param $cs i32)
    (param $cu i32)
    (param $worldS f64)
    (param $worldU f64)
    (param $summitH f64)
    (param $prominence f64)
    (param $d2 f64)
    (result i32)
    (local $insertIdx i32)
    (local $srcIdx i32)
    (local $dst8 i32)
    (local $src8 i32)
    (local $dst4 i32)
    (local $src4 i32)
    (local $seedLo i32)
    (local $h1 f64)
    (local $h2 f64)
    (local $promScale f64)

    (local.set $insertIdx (local.get $count))
    (if (i32.ge_s (local.get $count) (i32.const 24))
      (then
        (if (f64.ge (local.get $d2) (f64.load (i32.add (i32.const 768) (i32.shl (i32.const 23) (i32.const 3)))))
          (then (return (local.get $count)))
        )
        (local.set $insertIdx (i32.const 23))
      )
      (else
        (local.set $count (i32.add (local.get $count) (i32.const 1)))
      )
    )

    (block $done_shift
      (loop $loop_shift
        (br_if $done_shift (i32.le_s (local.get $insertIdx) (i32.const 0)))
        (local.set $srcIdx (i32.sub (local.get $insertIdx) (i32.const 1)))
        (br_if $done_shift
          (f64.ge (local.get $d2) (f64.load (i32.add (i32.const 768) (i32.shl (local.get $srcIdx) (i32.const 3)))))
        )
        (local.set $dst8 (i32.shl (local.get $insertIdx) (i32.const 3)))
        (local.set $src8 (i32.shl (local.get $srcIdx) (i32.const 3)))
        (local.set $dst4 (i32.shl (local.get $insertIdx) (i32.const 2)))
        (local.set $src4 (i32.shl (local.get $srcIdx) (i32.const 2)))
        (f64.store (i32.add (i32.const 256) (local.get $dst8)) (f64.load (i32.add (i32.const 256) (local.get $src8))))
        (f64.store (i32.add (i32.const 512) (local.get $dst8)) (f64.load (i32.add (i32.const 512) (local.get $src8))))
        (f64.store (i32.add (i32.const 768) (local.get $dst8)) (f64.load (i32.add (i32.const 768) (local.get $src8))))
        (f64.store (i32.add (i32.const 1024) (local.get $dst8)) (f64.load (i32.add (i32.const 1024) (local.get $src8))))
        (f64.store (i32.add (i32.const 1280) (local.get $dst8)) (f64.load (i32.add (i32.const 1280) (local.get $src8))))
        (f64.store (i32.add (i32.const 1536) (local.get $dst8)) (f64.load (i32.add (i32.const 1536) (local.get $src8))))
        (f64.store (i32.add (i32.const 1792) (local.get $dst8)) (f64.load (i32.add (i32.const 1792) (local.get $src8))))
        (f64.store (i32.add (i32.const 2048) (local.get $dst8)) (f64.load (i32.add (i32.const 2048) (local.get $src8))))
        (f64.store (i32.add (i32.const 2304) (local.get $dst8)) (f64.load (i32.add (i32.const 2304) (local.get $src8))))
        (i32.store (i32.add (i32.const 2560) (local.get $dst4)) (i32.load (i32.add (i32.const 2560) (local.get $src4))))
        (local.set $insertIdx (local.get $srcIdx))
        (br $loop_shift)
      )
    )

    (local.set $seedLo (i32.load (i32.const 128)))
    (local.set $h1 (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $seedLo) (i32.const 0x9e3779b1))))
    (local.set $h2 (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $seedLo) (i32.const 0x85ebca77))))
    (local.set $promScale (call $smoothstep (f64.const 12) (f64.const 120) (local.get $prominence)))

    (local.set $dst8 (i32.shl (local.get $insertIdx) (i32.const 3)))
    (local.set $dst4 (i32.shl (local.get $insertIdx) (i32.const 2)))
    (f64.store (i32.add (i32.const 256) (local.get $dst8)) (local.get $worldS))
    (f64.store (i32.add (i32.const 512) (local.get $dst8)) (local.get $worldU))
    (f64.store (i32.add (i32.const 768) (local.get $dst8)) (local.get $d2))
    (f64.store (i32.add (i32.const 1024) (local.get $dst8)) (local.get $summitH))
    (f64.store (i32.add (i32.const 1280) (local.get $dst8)) (local.get $prominence))
    (f64.store (i32.add (i32.const 1536) (local.get $dst8))
      (f64.mul
        (f64.add (f64.const 185) (f64.mul (f64.const 115) (local.get $promScale)))
        (f64.add (f64.const 0.88) (f64.mul (f64.const 0.24) (local.get $h1)))
      )
    )
    (f64.store (i32.add (i32.const 1792) (local.get $dst8))
      (f64.add (f64.const 1.2) (f64.mul (f64.const 0.25) (local.get $h1)))
    )
    (f64.store (i32.add (i32.const 2048) (local.get $dst8))
      (f64.mul (f64.sub (local.get $h2) (f64.const 0.5)) (f64.const 0.42))
    )
    (f64.store (i32.add (i32.const 2304) (local.get $dst8))
      (f64.mul (local.get $h1) (f64.const 6.2831853))
    )
    (i32.store (i32.add (i32.const 2560) (local.get $dst4))
      (select
        (i32.const 3)
        (i32.const 2)
        (i32.or (f64.gt (local.get $prominence) (f64.const 42)) (f64.gt (local.get $h2) (f64.const 0.55)))
      )
    )

    (local.get $count)
  )

  ;; Packs stacked 2-3 tier saucer GPU instances (`48 B` each) for cached peaks (`<= 24` peaks, `<= 72` tiers).
  (func (export "packTiers")
    (param $peakCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $circ f64)
    (param $maxCeilingH f64)
    (param $densityGain f64)
    (result i32)
    (local $i i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $tiers i32)
    (local $t i32)
    (local $tierCount i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $summitH f64)
    (local $prominence f64)
    (local $baseRadius f64)
    (local $elongation f64)
    (local $yawAngle f64)
    (local $phaseSeed f64)
    (local $baseDs f64)
    (local $baseDu f64)
    (local $dist f64)
    (local $distFade f64)
    (local $cosA f64)
    (local $sinA f64)
    (local $hoverM f64)
    (local $tierH f64)
    (local $scale f64)
    (local $radiusS f64)
    (local $radiusU f64)
    (local $thicknessM f64)
    (local $leeShift f64)
    (local $tierAlpha f64)
    (local $tierScaleAlpha f64)
    (local $outBase i32)
    (local $tf f64)
    (local $denom f64)

    (local.set $tiers (i32.const 0))
    (local.set $i (i32.const 0))

    (block $done_peaks
      (loop $loop_peaks
        (br_if $done_peaks (i32.ge_s (local.get $i) (local.get $peakCount)))

        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $worldS (f64.load (i32.add (i32.const 256) (local.get $off8))))
        (local.set $worldU (f64.load (i32.add (i32.const 512) (local.get $off8))))

        (local.set $baseDs
          (f64.sub
            (call $floor_mod
              (f64.add (f64.sub (local.get $worldS) (local.get $wrappedCamS)) (f64.mul (local.get $circ) (f64.const 0.5)))
              (local.get $circ)
            )
            (f64.mul (local.get $circ) (f64.const 0.5))
          )
        )
        (local.set $baseDu (f64.sub (local.get $worldU) (local.get $camU)))
        (local.set $dist
          (f64.sqrt (f64.add (f64.mul (local.get $baseDs) (local.get $baseDs)) (f64.mul (local.get $baseDu) (local.get $baseDu))))
        )
        (local.set $distFade
          (f64.sub
            (f64.const 1)
            (call $smoothstep (f64.mul (f64.const 6400) (f64.const 0.7)) (f64.const 6400) (local.get $dist))
          )
        )

        (if (f64.gt (local.get $distFade) (f64.const 0.01))
          (then
            (local.set $summitH (f64.load (i32.add (i32.const 1024) (local.get $off8))))
            (local.set $prominence (f64.load (i32.add (i32.const 1280) (local.get $off8))))
            (local.set $baseRadius (f64.load (i32.add (i32.const 1536) (local.get $off8))))
            (local.set $elongation (f64.load (i32.add (i32.const 1792) (local.get $off8))))
            (local.set $yawAngle (f64.load (i32.add (i32.const 2048) (local.get $off8))))
            (local.set $phaseSeed (f64.load (i32.add (i32.const 2304) (local.get $off8))))
            (local.set $tierCount (i32.load (i32.add (i32.const 2560) (local.get $off4))))

            (local.set $cosA (call $trig (local.get $yawAngle) (i32.const 1)))
            (local.set $sinA (call $trig (local.get $yawAngle) (i32.const 0)))
            (local.set $denom
              (f64.convert_i32_s
                (select (i32.const 1) (i32.sub (local.get $tierCount) (i32.const 1)) (i32.ge_s (i32.const 1) (i32.sub (local.get $tierCount) (i32.const 1))))
              )
            )

            (local.set $t (i32.const 0))
            (block $done_tiers
              (loop $loop_tiers
                (br_if $done_tiers (i32.ge_s (local.get $t) (local.get $tierCount)))
                (br_if $done_tiers (i32.ge_s (local.get $tiers) (i32.const 72)))

                (local.set $tf (f64.convert_i32_s (local.get $t)))
                (local.set $hoverM
                  (f64.add
                    (f64.add (f64.const 72) (f64.mul (local.get $tf) (f64.const 64)))
                    (f64.mul (f64.div (local.get $phaseSeed) (f64.const 6.2831853)) (f64.const 16))
                  )
                )
                (local.set $tierH (f64.add (local.get $summitH) (local.get $hoverM)))

                (if (f64.le (local.get $tierH) (local.get $maxCeilingH))
                  (then
                    (local.set $scale
                      (if (result f64) (i32.eq (local.get $t) (i32.const 0))
                        (then (f64.const 1.0))
                        (else (select (f64.const 0.77) (f64.const 0.56) (i32.eq (local.get $t) (i32.const 1))))
                      )
                    )
                    (local.set $radiusS (f64.mul (f64.mul (local.get $baseRadius) (local.get $scale)) (local.get $elongation)))
                    (local.set $radiusU (f64.mul (local.get $baseRadius) (local.get $scale)))
                    (local.set $thicknessM
                      (f64.mul
                        (f64.add (f64.const 26) (f64.mul (f64.const 14) (call $smoothstep (f64.const 12) (f64.const 110) (local.get $prominence))))
                        (f64.sub (f64.const 1) (f64.mul (local.get $tf) (f64.const 0.16)))
                      )
                    )
                    (local.set $leeShift (f64.mul (local.get $tf) (f64.const 24)))
                    (local.set $tierScaleAlpha
                      (if (result f64) (i32.eq (local.get $t) (i32.const 0))
                        (then (f64.const 0.92))
                        (else (select (f64.const 0.82) (f64.const 0.68) (i32.eq (local.get $t) (i32.const 1))))
                      )
                    )
                    (local.set $tierAlpha
                      (f64.mul
                        (f64.mul (f64.mul (f64.const 0.42) (local.get $densityGain)) (local.get $distFade))
                        (local.get $tierScaleAlpha)
                      )
                    )

                    (local.set $outBase (i32.add (i32.const 4096) (i32.mul (local.get $tiers) (i32.const 48))))
                    (f32.store (local.get $outBase)
                      (f32.demote_f64 (f64.add (local.get $baseDs) (f64.mul (local.get $cosA) (local.get $leeShift))))
                    )
                    (f32.store (i32.add (local.get $outBase) (i32.const 4))
                      (f32.demote_f64 (f64.add (local.get $baseDu) (f64.mul (local.get $sinA) (local.get $leeShift))))
                    )
                    (f32.store (i32.add (local.get $outBase) (i32.const 8)) (f32.demote_f64 (local.get $tierH)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 12)) (f32.demote_f64 (local.get $thicknessM)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 16)) (f32.demote_f64 (local.get $radiusS)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 20)) (f32.demote_f64 (local.get $radiusU)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 24)) (f32.demote_f64 (local.get $cosA)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 28)) (f32.demote_f64 (local.get $sinA)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 32)) (f32.demote_f64 (local.get $tierAlpha)))
                    (f32.store (i32.add (local.get $outBase) (i32.const 36))
                      (f32.demote_f64 (f64.add (local.get $phaseSeed) (f64.mul (local.get $tf) (f64.const 1.7))))
                    )
                    (f32.store (i32.add (local.get $outBase) (i32.const 40))
                      (f32.demote_f64 (f64.div (local.get $tf) (local.get $denom)))
                    )
                    (f32.store (i32.add (local.get $outBase) (i32.const 44)) (f32.const 0))

                    (local.set $tiers (i32.add (local.get $tiers) (i32.const 1)))
                  )
                )

                (local.set $t (i32.add (local.get $t) (i32.const 1)))
                (br $loop_tiers)
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_peaks)
      )
    )

    (local.get $tiers)
  )
)

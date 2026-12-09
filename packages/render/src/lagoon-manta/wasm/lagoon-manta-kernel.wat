;; Zero-import placement, 64-bit SplitMix64 cell-hashing, and warm-frame packing kernel
;; for `render/lagoon-manta` (`?flags=lagoon-manta`, #736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic growth).
;;
;; Memory layout (byte offsets):
;;   0..7       seedKey (i64)
;;   8..15      keepThreshold (f64)
;;   16..31     candAbsS[2] (f64)
;;   32..47     candU[2] (f64)
;;   48..95     candProps[2 * 6] (f32: sizeM, orbitR, angSpeed, phase, flapRate, kind)
;;   256..1279  anchorAbsS[128] (f64)
;;   1280..2303 anchorU[128] (f64)
;;   2304..6399 anchorProps[128 * 8] (f32, 32 B stride: sizeM, orbitR, angSpeed, phase, flapRate, kind, depthVis, pad)
;;   8192..14335 packed[128 * 12] (f32, 48 B stride)
(module
  (memory (export "mem") 1)

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.mul
      (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11)))
      (f64.const 1.1102230246251565e-16))
  )

  ;; Evaluates 64-bit SplitMix64 hashes & generates 0..2 candidate lagoon slots into cand*.
  ;; Returns slotCount (0, 1, or 2).
  (func (export "evalLagoonCell")
    (param $cellS f64)
    (param $cellU f64)
    (param $centerS f64)
    (param $centerU f64)
    (param $bedCenter f64)
    (param $circ f64)
    (result i32)
    (local $seedKey i64)
    (local $baseHash i64)
    (local $slotCount i32)
    (local $slot i32)
    (local $sh i64)
    (local $sh2 i64)
    (local $sh3 i64)
    (local $kind i32)
    (local $rSize f64)
    (local $rOrbit f64)
    (local $sign f64)
    (local $fOff i32)
    (local $pOff i32)

    (if (i32.or (i32.eqz (f64.eq (local.get $circ) (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )

    (local.set $seedKey (i64.load offset=0 (i32.const 0)))
    (local.set $baseHash
      (call $mix64
        (i64.xor
          (i64.xor
            (local.get $seedKey)
            (i64.mul (i64.trunc_f64_s (local.get $cellS)) (i64.const 0x9e3779b185ebca87)))
          (i64.mul (i64.trunc_f64_s (local.get $cellU)) (i64.const 0xc2b2ae3d27d4eb4f)))))

    (if (f64.gt (call $u01 (local.get $baseHash)) (f64.load offset=8 (i32.const 0)))
      (then (return (i32.const 0)))
    )

    (local.set $slotCount (i32.const 1))
    (if (f64.ge (local.get $bedCenter) (f64.const -10.5))
      (then
        (if (f64.lt (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x1234)))) (f64.const 0.45))
          (then (local.set $slotCount (i32.const 2)))
        )
      )
    )

    (local.set $slot (i32.const 0))
    (loop $slots
      (local.set $sh
        (call $mix64
          (i64.xor
            (local.get $baseHash)
            (i64.mul (i64.extend_i32_s (i32.add (local.get $slot) (i32.const 1))) (i64.const 0x2545f4914f6cdd1d)))))
      (local.set $sh2 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x94d049bb133111eb))))
      (local.set $sh3 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0xbf58476d1ce4e5b9))))

      (local.set $fOff (i32.shl (local.get $slot) (i32.const 3)))
      (f64.store offset=16 (local.get $fOff)
        (call $floorMod
          (f64.add
            (local.get $centerS)
            (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh)) (f64.const 0.5)) (f64.const 48.0)) (f64.const 0.65)))
          (local.get $circ)))
      (f64.store offset=32 (local.get $fOff)
        (f64.add
          (local.get $centerU)
          (f64.mul (f64.mul (f64.sub (call $u01 (local.get $sh2)) (f64.const 0.5)) (f64.const 48.0)) (f64.const 0.65))))

      (local.set $kind
        (if (result i32) (i32.eqz (local.get $slot))
          (then (select (i32.const 0) (i32.const 1) (f64.lt (call $u01 (local.get $sh3)) (f64.const 0.72))))
          (else (i32.const 1))))

      (local.set $rSize (call $u01 (call $mix64 (i64.xor (local.get $sh3) (i64.const 0x4444)))))
      (local.set $rOrbit (call $u01 (call $mix64 (i64.xor (local.get $sh2) (i64.const 0x8888)))))
      (local.set $sign
        (select (f64.const 1.0) (f64.const -1.0)
          (f64.lt (call $u01 (call $mix64 (i64.xor (local.get $sh) (i64.const 0xaaaaa)))) (f64.const 0.5))))

      (local.set $pOff (i32.mul (local.get $slot) (i32.const 24)))
      (if (i32.eqz (local.get $kind))
        (then
          ;; sizeM, orbitRadiusM, angularSpeed, phase, flapRate, kind
          (f32.store offset=48 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 4.8) (f64.mul (local.get $rSize) (f64.const 3.0)))))
          (f32.store offset=52 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 8.5) (f64.mul (local.get $rOrbit) (f64.const 11.5)))))
          (f32.store offset=56 (local.get $pOff) (f32.demote_f64 (f64.mul (local.get $sign) (f64.add (f64.const 0.11) (f64.mul (local.get $rOrbit) (f64.const 0.08))))))
          (f32.store offset=64 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 1.85) (f64.mul (local.get $rSize) (f64.const 0.75)))))
          (f32.store offset=68 (local.get $pOff) (f32.const 0.0))
        )
        (else
          (f32.store offset=48 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 3.6) (f64.mul (local.get $rSize) (f64.const 2.4)))))
          (f32.store offset=52 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 4.5) (f64.mul (local.get $rOrbit) (f64.const 6.5)))))
          (f32.store offset=56 (local.get $pOff) (f32.demote_f64 (f64.mul (local.get $sign) (f64.add (f64.const 0.18) (f64.mul (local.get $rOrbit) (f64.const 0.12))))))
          (f32.store offset=64 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 3.2) (f64.mul (local.get $rSize) (f64.const 1.4)))))
          (f32.store offset=68 (local.get $pOff) (f32.const 1.0))
        )
      )
      (f32.store offset=60 (local.get $pOff)
        (f32.demote_f64 (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $sh) (i64.const 0x5555)))) (f64.const 6.283185307179586))))

      (local.set $slot (i32.add (local.get $slot) (i32.const 1)))
      (br_if $slots (i32.lt_s (local.get $slot) (local.get $slotCount)))
    )

    (local.get $slotCount)
  )

  ;; Packs visible cached lagoon manta & school anchors into packed[128 * 12] (stride 48 B).
  ;; Returns visibleCount (<= cappedMax).
  (func (export "packLagoonMantas")
    (param $anchorCount i32)
    (param $cappedMax i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $hoverH f64)
    (param $circ f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $halfC f64)
    (local $maxR2 f64)
    (local $edge0 f64)
    (local $edge1 f64)
    (local $ds f64)
    (local $du f64)
    (local $d2 f64)
    (local $dist f64)
    (local $t f64)
    (local $distFade f64)
    (local $fOff i32)
    (local $aOff i32)
    (local $pOff i32)
    (local $hoverF32 f32)

    (if (i32.le_s (local.get $anchorCount) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $anchorCount) (i32.const 128))
      (then (local.set $anchorCount (i32.const 128)))
    )
    (if (i32.le_s (local.get $cappedMax) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $cappedMax) (i32.const 128))
      (then (local.set $cappedMax (i32.const 128)))
    )
    (if (i32.or (i32.eqz (f64.eq (local.get $circ) (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $circ)))
    (local.set $maxR2 (f64.const 230400.0)) ;; 480 * 480
    (local.set $edge0 (f64.const 297.6))    ;; 480 * 0.62
    (local.set $edge1 (f64.const 480.0))
    (local.set $hoverF32 (f32.demote_f64 (local.get $hoverH)))
    (local.set $visible (i32.const 0))
    (local.set $i (i32.const 0))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $visible) (local.get $cappedMax)))

        (local.set $fOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $ds
          (call $floorMod
            (f64.sub (f64.load offset=256 (local.get $fOff)) (local.get $wrappedCamS))
            (local.get $circ)))
        (if (f64.gt (local.get $ds) (local.get $halfC))
          (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
        )
        (local.set $du (f64.sub (f64.load offset=1280 (local.get $fOff)) (local.get $camU)))
        (local.set $d2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))

        (if (f64.le (local.get $d2) (local.get $maxR2))
          (then
            (local.set $dist (f64.sqrt (local.get $d2)))
            (local.set $t
              (f64.min (f64.const 1.0)
                (f64.max (f64.const 0.0)
                  (f64.div
                    (f64.sub (local.get $dist) (local.get $edge0))
                    (f64.sub (local.get $edge1) (local.get $edge0))))))
            (local.set $distFade
              (f64.sub (f64.const 1.0)
                (f64.mul (f64.mul (local.get $t) (local.get $t))
                  (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))))
            (if (f64.gt (local.get $distFade) (f64.const 0.005))
              (then
                (local.set $aOff (i32.shl (local.get $i) (i32.const 5)))
                (local.set $pOff (i32.mul (local.get $visible) (i32.const 48)))

                ;; v0 = [dsM, duM, waterHoverH, sizeM]
                (f32.store offset=8192 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
                (f32.store offset=8196 (local.get $pOff) (f32.demote_f64 (local.get $du)))
                (f32.store offset=8200 (local.get $pOff) (local.get $hoverF32))
                (f32.store offset=8204 (local.get $pOff) (f32.load offset=2304 (local.get $aOff)))

                ;; v1 = [orbitRadiusM, angularSpeed, phase, flapRate]
                (f32.store offset=8208 (local.get $pOff) (f32.load offset=2308 (local.get $aOff)))
                (f32.store offset=8212 (local.get $pOff) (f32.load offset=2312 (local.get $aOff)))
                (f32.store offset=8216 (local.get $pOff) (f32.load offset=2316 (local.get $aOff)))
                (f32.store offset=8220 (local.get $pOff) (f32.load offset=2320 (local.get $aOff)))

                ;; v2 = [kind, depthVis, distFade, 0]
                (f32.store offset=8224 (local.get $pOff) (f32.load offset=2324 (local.get $aOff)))
                (f32.store offset=8228 (local.get $pOff) (f32.load offset=2328 (local.get $aOff)))
                (f32.store offset=8232 (local.get $pOff) (f32.demote_f64 (local.get $distFade)))
                (f32.store offset=8236 (local.get $pOff) (f32.const 0.0))

                (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $loop (i32.lt_s (local.get $i) (local.get $anchorCount)))
      )
    )

    (local.get $visible)
  )
)

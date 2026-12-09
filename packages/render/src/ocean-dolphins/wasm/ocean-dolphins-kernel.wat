;; Zero-import placement, 64-bit SplitMix64 pod hashing + echelon geometry, and warm-frame packing
;; kernel for `render/ocean-dolphins` (`?flags=ocean-dolphins`, #736, #3111).
;; Single 64 KiB static linear memory page; fixed size (no dynamic growth).
;;
;; Memory layout (byte offsets):
;;   0..7         seedKey (i64)
;;   8..15        podKeepThreshold (f64)
;;   16..47       candAbsS[4] (f64)
;;   48..79       candU[4] (f64)
;;   80..207      candProps[4 * 8] (f32, 32 B stride: arcHeightM, leapSpanM, dirS, dirU, bodyLenM, cycleHz, phase, facing)
;;   256..1279    anchorAbsS[128] (f64)
;;   1280..2303   anchorU[128] (f64)
;;   2304..6399   anchorProps[128 * 8] (f32, 32 B stride)
;;   8192..14335  packed[128 * 12] (f32, 48 B stride)
(module
  (memory (export "mem") 1)

  (func $floorMod (param $a f64) (param $m f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.floor (f64.div (local.get $a) (local.get $m))) (local.get $m)))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min (f64.const 1.0)
        (f64.max (f64.const 0.0)
          (f64.div
            (f64.sub (local.get $x) (local.get $edge0))
            (f64.sub (local.get $edge1) (local.get $edge0))))))
    (f64.mul (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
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

  ;; Quadrant-folded 13th/14th-degree Cody-Waite sine (< 1e-14 error).
  (func $sin (param $x f64) (result f64)
    (local $n f64)
    (local $r f64)
    (local $r2 f64)
    (local $q f64)
    (local $val f64)
    (if (i32.or
          (i32.eqz (f64.eq (local.get $x) (local.get $x)))
          (f64.gt (f64.abs (local.get $x)) (f64.const 1e9)))
      (then (return (f64.const 0.0)))
    )
    (local.set $n (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 1.5707963267948966)))
        (f64.mul (local.get $n) (f64.const 6.123233995736766e-17))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $q
      (f64.sub (local.get $n) (f64.mul (f64.const 4.0) (f64.floor (f64.mul (local.get $n) (f64.const 0.25))))))
    (if (i32.or (f64.lt (local.get $q) (f64.const 0.5)) (i32.and (f64.ge (local.get $q) (f64.const 1.5)) (f64.lt (local.get $q) (f64.const 2.5))))
      (then
        (local.set $val
          (f64.mul
            (local.get $r)
            (f64.add (f64.const 1.0)
              (f64.mul (local.get $r2)
                (f64.add (f64.const -0.16666666666666666)
                  (f64.mul (local.get $r2)
                    (f64.add (f64.const 8.333333333333334e-3)
                      (f64.mul (local.get $r2)
                        (f64.add (f64.const -1.984126984126984e-4)
                          (f64.mul (local.get $r2)
                            (f64.add (f64.const 2.7557319223985893e-6)
                              (f64.mul (local.get $r2)
                                (f64.add (f64.const -2.505210838544172e-8)
                                  (f64.mul (local.get $r2) (f64.const 1.6059043836821613e-10)))))))))))))))
      )
      (else
        (local.set $val
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r2)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $r2)
                  (f64.add (f64.const 4.1666666666666664e-2)
                    (f64.mul (local.get $r2)
                      (f64.add (f64.const -1.388888888888889e-3)
                        (f64.mul (local.get $r2)
                          (f64.add (f64.const 2.48015873015873e-5)
                            (f64.mul (local.get $r2)
                              (f64.add (f64.const -2.7557319223985893e-7)
                                (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9))))))))))))))
      )
    )
    (if (f64.ge (local.get $q) (f64.const 1.5))
      (then (return (f64.neg (local.get $val))))
    )
    (local.get $val)
  )

  ;; Evaluates 64-bit SplitMix64 pod hash and writes 3..4 echelon dolphin candidates into cand*.
  ;; Returns podSize (0, 3, or 4).
  (func (export "evalDolphinPod")
    (param $cellS f64)
    (param $cellU f64)
    (param $centerS f64)
    (param $centerU f64)
    (param $circ f64)
    (result i32)
    (local $seedKey i64)
    (local $baseHash i64)
    (local $podHeading f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $sideS f64)
    (local $sideU f64)
    (local $podCycleHz f64)
    (local $podBasePhase f64)
    (local $podSize i32)
    (local $podJitterS f64)
    (local $podJitterU f64)
    (local $facing f32)
    (local $dirSF32 f32)
    (local $dirUF32 f32)
    (local $cycleF32 f32)
    (local $member i32)
    (local $mh i64)
    (local $mh2 i64)
    (local $latOff f64)
    (local $trailOff f64)
    (local $rArc f64)
    (local $rBody f64)
    (local $phase f64)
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

    (local.set $podHeading
      (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x1111)))) (f64.const 6.283185307179586)))
    (local.set $dirS (call $sin (f64.add (local.get $podHeading) (f64.const 1.5707963267948966))))
    (local.set $dirU (call $sin (local.get $podHeading)))
    (local.set $sideS (f64.neg (local.get $dirU)))
    (local.set $sideU (local.get $dirS))
    (local.set $podCycleHz
      (f64.add (f64.const 0.19)
        (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x2222)))) (f64.const 0.08))))
    (local.set $podBasePhase (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x3333)))))
    (local.set $podSize
      (select (i32.const 3) (i32.const 4)
        (f64.lt (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x4444)))) (f64.const 0.55))))
    (local.set $podJitterS
      (f64.mul
        (f64.mul
          (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x5555)))) (f64.const 0.5))
          (f64.const 80.0))
        (f64.const 0.45)))
    (local.set $podJitterU
      (f64.mul
        (f64.mul
          (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $baseHash) (i64.const 0x6666)))) (f64.const 0.5))
          (f64.const 80.0))
        (f64.const 0.45)))

    (local.set $dirSF32 (f32.demote_f64 (local.get $dirS)))
    (local.set $dirUF32 (f32.demote_f64 (local.get $dirU)))
    (local.set $cycleF32 (f32.demote_f64 (local.get $podCycleHz)))
    (local.set $facing (select (f32.const 1.0) (f32.const -1.0) (f64.ge (local.get $dirS) (f64.const 0.0))))

    (local.set $member (i32.const 0))
    (loop $members
      (local.set $mh
        (call $mix64
          (i64.xor
            (local.get $baseHash)
            (i64.mul (i64.extend_i32_s (i32.add (local.get $member) (i32.const 1))) (i64.const 0x2545f4914f6cdd1d)))))
      (local.set $mh2 (call $mix64 (i64.xor (local.get $mh) (i64.const 0x94d049bb133111eb))))

      (local.set $latOff
        (f64.add
          (f64.mul
            (f64.sub
              (f64.convert_i32_s (local.get $member))
              (f64.mul (f64.convert_i32_s (i32.sub (local.get $podSize) (i32.const 1))) (f64.const 0.5)))
            (f64.const 4.8))
          (f64.mul (f64.sub (call $u01 (local.get $mh)) (f64.const 0.5)) (f64.const 1.4))))
      (local.set $trailOff
        (f64.add
          (f64.mul (f64.neg (f64.convert_i32_s (local.get $member))) (f64.const 3.2))
          (f64.mul (f64.sub (call $u01 (local.get $mh2)) (f64.const 0.5)) (f64.const 1.6))))

      (local.set $fOff (i32.shl (local.get $member) (i32.const 3)))
      (f64.store offset=16 (local.get $fOff)
        (call $floorMod
          (f64.add
            (f64.add (local.get $centerS) (local.get $podJitterS))
            (f64.add (f64.mul (local.get $dirS) (local.get $trailOff)) (f64.mul (local.get $sideS) (local.get $latOff))))
          (local.get $circ)))
      (f64.store offset=48 (local.get $fOff)
        (f64.add
          (f64.add (local.get $centerU) (local.get $podJitterU))
          (f64.add (f64.mul (local.get $dirU) (local.get $trailOff)) (f64.mul (local.get $sideU) (local.get $latOff)))))

      (local.set $rArc (call $u01 (call $mix64 (i64.xor (local.get $mh) (i64.const 0x7777)))))
      (local.set $rBody (call $u01 (call $mix64 (i64.xor (local.get $mh2) (i64.const 0x8888)))))
      (local.set $phase
        (f64.add
          (f64.add (local.get $podBasePhase) (f64.mul (f64.convert_i32_s (local.get $member)) (f64.const 0.11)))
          (f64.add
            (f64.mul (f64.sub (call $u01 (local.get $mh)) (f64.const 0.5)) (f64.const 0.03))
            (f64.const 1.0))))
      (local.set $phase (f64.sub (local.get $phase) (f64.trunc (local.get $phase))))

      (local.set $pOff (i32.shl (local.get $member) (i32.const 5)))
      ;; [0]=arcHeightM, [1]=leapSpanM, [2]=dirS, [3]=dirU, [4]=bodyLenM, [5]=cycleHz, [6]=phase, [7]=facing
      (f32.store offset=80 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 2.4) (f64.mul (local.get $rArc) (f64.const 2.1)))))
      (f32.store offset=84 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 7.5) (f64.mul (local.get $rArc) (f64.const 4.5)))))
      (f32.store offset=88 (local.get $pOff) (local.get $dirSF32))
      (f32.store offset=92 (local.get $pOff) (local.get $dirUF32))
      (f32.store offset=96 (local.get $pOff) (f32.demote_f64 (f64.add (f64.const 2.9) (f64.mul (local.get $rBody) (f64.const 1.1)))))
      (f32.store offset=100 (local.get $pOff) (local.get $cycleF32))
      (f32.store offset=104 (local.get $pOff) (f32.demote_f64 (local.get $phase)))
      (f32.store offset=108 (local.get $pOff) (local.get $facing))

      (local.set $member (i32.add (local.get $member) (i32.const 1)))
      (br_if $members (i32.lt_s (local.get $member) (local.get $podSize)))
    )

    (local.get $podSize)
  )

  ;; Packs visible cached dolphin anchors into packed[128 * 12] (stride 48 B).
  ;; Returns visibleCount (<= cappedMax).
  (func (export "packOceanDolphins")
    (param $anchorCount i32)
    (param $cappedMax i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $d2 f64)
    (local $dist f64)
    (local $distFade f64)
    (local $fOff i32)
    (local $aOff i32)
    (local $pOff i32)

    (if (i32.or (i32.le_s (local.get $anchorCount) (i32.const 0)) (i32.le_s (local.get $cappedMax) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $anchorCount) (i32.const 128))
      (then (local.set $anchorCount (i32.const 128)))
    )
    (if (i32.gt_s (local.get $cappedMax) (i32.const 128))
      (then (local.set $cappedMax (i32.const 128)))
    )
    (if (i32.or (i32.eqz (f64.eq (local.get $circ) (local.get $circ))) (f64.le (local.get $circ) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )

    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $circ)))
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

        (if (f64.le (local.get $d2) (f64.const 409600.0)) ;; 640 * 640
          (then
            (local.set $dist (f64.sqrt (local.get $d2)))
            (local.set $distFade
              (f64.mul
                (call $smoothstep (f64.const 3.0) (f64.const 10.0) (local.get $dist))
                (f64.sub (f64.const 1.0) (call $smoothstep (f64.const 416.0) (f64.const 640.0) (local.get $dist)))))
            (if (f64.gt (local.get $distFade) (f64.const 0.005))
              (then
                (local.set $aOff (i32.shl (local.get $i) (i32.const 5)))
                (local.set $pOff (i32.mul (local.get $visible) (i32.const 48)))

                ;; v0 = [dsM, duM, arcHeightM, leapSpanM]
                (f32.store offset=8192 (local.get $pOff) (f32.demote_f64 (local.get $ds)))
                (f32.store offset=8196 (local.get $pOff) (f32.demote_f64 (local.get $du)))
                (f32.store offset=8200 (local.get $pOff) (f32.load offset=2304 (local.get $aOff)))
                (f32.store offset=8204 (local.get $pOff) (f32.load offset=2308 (local.get $aOff)))

                ;; v1 = [dirS, dirU, bodyLenM, cycleHz]
                (f32.store offset=8208 (local.get $pOff) (f32.load offset=2312 (local.get $aOff)))
                (f32.store offset=8212 (local.get $pOff) (f32.load offset=2316 (local.get $aOff)))
                (f32.store offset=8216 (local.get $pOff) (f32.load offset=2320 (local.get $aOff)))
                (f32.store offset=8220 (local.get $pOff) (f32.load offset=2324 (local.get $aOff)))

                ;; v2 = [phase, facing, distFade, 0]
                (f32.store offset=8224 (local.get $pOff) (f32.load offset=2328 (local.get $aOff)))
                (f32.store offset=8228 (local.get $pOff) (f32.load offset=2332 (local.get $aOff)))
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

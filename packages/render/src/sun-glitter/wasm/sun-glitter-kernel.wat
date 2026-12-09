;; Zero-import static-memory WebAssembly kernel for SunGlitterPass (`?flags=sun-glitter`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x1BFF : CAND_BUF (112 * 64 B = 7,168 B, 8 * f64):
;;                      [worldS, worldU, ts0, sOffsetM, halfLenM, halfWidM, distFade, laneFade]
;;   0x1C00 .. 0x1F7F : BEDH_BUF (112 * 8 B = 896 B, f64 signed bedH from height sampler)
;;   0x2000 .. 0x387F : CACHE_SLOTS_BUF (112 * 56 B = 6,272 B, 7 * f64):
;;                      [worldS, worldU, halfLenM, halfWidM, phaseS, phaseU, weight]
;;   0x4000 .. 0x4DFF : OUT_INST_BUF (112 * 32 B = 3,584 B, 8 * f32)
(module
  (memory (export "mem") 1 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.ne (f64.sub (local.get $v) (local.get $v)) (f64.const 0))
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
        (return (select (f64.const 1) (f64.const 0) (f64.ge (local.get $x) (local.get $edge1))))))
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0)
        (f64.const 1)))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  (func $detRem (param $a f64) (param $n f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n)))
  )

  (func $detFloorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $a) (f64.const 0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (local.get $a)))
    )
    (local.set $r (call $detRem (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n))
          (then (return (f64.const 0)))
        )
        (return (local.get $r))
      )
    )
    (if (f64.ge (local.get $r) (local.get $n))
      (then (return (f64.const 0)))
    )
    (local.get $r)
  )

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $C f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $toS) (local.get $fromS)))
    (if (f64.gt (local.get $C) (f64.const 0))
      (then
        (local.set $half (f64.mul (local.get $C) (f64.const 0.5)))
        (local.set $d (f64.sub (call $detFloorMod (f64.add (local.get $d) (local.get $half)) (local.get $C)) (local.get $half)))))
    (local.get $d)
  )

  (func $isOneillWindow (param $pairs i32) (param $sNorm f64) (result i32)
    (local $f f64)
    (local $p f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0))
                (f64.ne (f64.sub (local.get $sNorm) (local.get $sNorm)) (f64.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $f (call $detFloorMod (local.get $sNorm) (f64.const 1)))
    (local.set $p (call $detFloorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.const 1)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isSunGlitterInWindow (param $pairs i32) (param $circ f64) (param $worldS f64) (param $halfExt f64) (result i32)
    (local $sNorm f64)
    (local $margin f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (f64.le (local.get $circ) (f64.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (call $detFloorMod (f64.div (local.get $worldS) (local.get $circ)) (f64.const 1)))
    (local.set $margin
      (f64.add
        (f64.div (local.get $halfExt) (local.get $circ))
        (f64.div (f64.const 0.015) (f64.mul (f64.const 2) (f64.convert_i32_s (local.get $pairs))))))
    (if (call $isOneillWindow (local.get $pairs) (local.get $sNorm)) (then (return (i32.const 1))))
    (if (call $isOneillWindow (local.get $pairs) (f64.sub (local.get $sNorm) (local.get $margin))) (then (return (i32.const 1))))
    (call $isOneillWindow (local.get $pairs) (f64.add (local.get $sNorm) (local.get $margin)))
  )

  ;; Step 1: Collect up to 16x7 = 112 candidate tiles along the solar-azimuth road into CAND_BUF.
  (func (export "collectGlitterCandidates")
    (param $circ f64)
    (param $halfW f64)
    (param $cellS f64)
    (param $cellU f64)
    (param $dirS f64)
    (param $dirU f64)
    (param $tileBaseM f64)
    (param $bandPairs i32)
    (result i32)
    (local $anchorS f64)
    (local $anchorU f64)
    (local $perpS f64)
    (local $perpU f64)
    (local $prevDist f64)
    (local $step i32)
    (local $lane i32)
    (local $t f64)
    (local $nextDist f64)
    (local $centerDist f64)
    (local $segLen f64)
    (local $roadHalfW f64)
    (local $laneSpacing f64)
    (local $halfLenM f64)
    (local $halfWidM f64)
    (local $distFade f64)
    (local $uLimit f64)
    (local $footprintM f64)
    (local $crossOff f64)
    (local $rawS f64)
    (local $rawU f64)
    (local $worldS f64)
    (local $ts0 f64)
    (local $sOffsetM f64)
    (local $laneNorm f64)
    (local $laneFade f64)
    (local $count i32)
    (local $base i32)

    (local.set $anchorS (f64.mul (f64.add (local.get $cellS) (f64.const 0.5)) (f64.const 160)))
    (local.set $anchorU (f64.mul (f64.add (local.get $cellU) (f64.const 0.5)) (f64.const 160)))
    (local.set $perpS (f64.neg (local.get $dirU)))
    (local.set $perpU (local.get $dirS))
    (local.set $prevDist (f64.const 40))

    (block $doneStep
      (loop $loopStep
        (br_if $doneStep (i32.ge_s (local.get $step) (i32.const 16)))
        (local.set $t (f64.div (f64.convert_i32_s (local.get $step)) (f64.const 15)))
        (local.set $nextDist
          (f64.add
            (f64.const 40)
            (f64.mul
              (f64.const 9600)
              (f64.add
                (f64.add
                  (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.const 0.82))
                  (f64.mul (local.get $t) (f64.const 0.18)))
                (f64.const 0.015)))))
        (local.set $centerDist (f64.mul (f64.const 0.5) (f64.add (local.get $prevDist) (local.get $nextDist))))
        (local.set $segLen (f64.max (f64.const 45) (f64.sub (local.get $nextDist) (local.get $prevDist))))
        (local.set $roadHalfW (f64.max (f64.const 90) (f64.mul (local.get $centerDist) (f64.const 0.34))))
        (local.set $laneSpacing (f64.div (local.get $roadHalfW) (f64.const 3)))
        (local.set $halfLenM (f64.mul (local.get $segLen) (f64.const 0.72)))
        (local.set $halfWidM (f64.max (f64.const 55) (f64.mul (local.get $laneSpacing) (f64.const 0.72))))
        (local.set $distFade
          (f64.sub (f64.const 1) (call $smoothstep (f64.const 6800) (f64.const 9800) (local.get $centerDist))))
        (local.set $uLimit (f64.sub (local.get $halfW) (local.get $halfWidM)))
        (local.set $footprintM (f64.max (local.get $halfLenM) (local.get $halfWidM)))

        (local.set $lane (i32.const -3))
        (block $doneLane
          (loop $loopLane
            (br_if $doneLane
              (i32.or
                (i32.gt_s (local.get $lane) (i32.const 3))
                (i32.ge_u (local.get $count) (i32.const 112))))
            (block $contLane
              (local.set $crossOff (f64.mul (f64.convert_i32_s (local.get $lane)) (local.get $laneSpacing)))
              (local.set $rawS
                (f64.add
                  (f64.add (local.get $anchorS) (f64.mul (local.get $dirS) (local.get $centerDist)))
                  (f64.mul (local.get $perpS) (local.get $crossOff))))
              (local.set $rawU
                (f64.add
                  (f64.add (local.get $anchorU) (f64.mul (local.get $dirU) (local.get $centerDist)))
                  (f64.mul (local.get $perpU) (local.get $crossOff))))
              (br_if $contLane (f64.gt (f64.abs (local.get $rawU)) (local.get $uLimit)))

              (local.set $worldS
                (if (result f64) (f64.gt (local.get $circ) (f64.const 0))
                  (then (call $detFloorMod (local.get $rawS) (local.get $circ)))
                  (else (local.get $rawS))))
              (br_if $contLane
                (call $isSunGlitterInWindow (local.get $bandPairs) (local.get $circ) (local.get $worldS) (local.get $footprintM)))

              (local.set $ts0 (f64.floor (f64.div (local.get $worldS) (local.get $tileBaseM))))
              (local.set $sOffsetM (f64.sub (local.get $worldS) (f64.mul (local.get $ts0) (local.get $tileBaseM))))
              (local.set $laneNorm (f64.div (f64.abs (f64.convert_i32_s (local.get $lane))) (f64.const 3)))
              (local.set $laneFade
                (f64.sub (f64.const 1) (f64.mul (f64.mul (f64.const 0.55) (local.get $laneNorm)) (local.get $laneNorm))))

              (local.set $base (i32.mul (local.get $count) (i32.const 64)))
              (f64.store offset=0 (local.get $base) (local.get $worldS))
              (f64.store offset=8 (local.get $base) (local.get $rawU))
              (f64.store offset=16 (local.get $base) (local.get $ts0))
              (f64.store offset=24 (local.get $base) (local.get $sOffsetM))
              (f64.store offset=32 (local.get $base) (local.get $halfLenM))
              (f64.store offset=40 (local.get $base) (local.get $halfWidM))
              (f64.store offset=48 (local.get $base) (local.get $distFade))
              (f64.store offset=56 (local.get $base) (local.get $laneFade))
              (local.set $count (i32.add (local.get $count) (i32.const 1)))
            )
            (local.set $lane (i32.add (local.get $lane) (i32.const 1)))
            (br $loopLane)
          )
        )
        (local.set $prevDist (local.get $nextDist))
        (local.set $step (i32.add (local.get $step) (i32.const 1)))
        (br $loopStep)
      )
    )
    (local.get $count)
  )

  ;; Step 2: Filter evaluated BEDH_BUF (finite && <= maxBedM), compute weight/phases, write CACHE_SLOTS_BUF.
  (func (export "buildGlitterCache")
    (param $candCount i32)
    (param $maxPatches i32)
    (param $maxBedM f64)
    (result i32)
    (local $i i32)
    (local $count i32)
    (local $bedH f64)
    (local $depthGain f64)
    (local $cBase i32)
    (local $sBase i32)
    (local $worldS f64)
    (local $worldU f64)

    (block $done
      (loop $loop
        (br_if $done
          (i32.or
            (i32.ge_u (local.get $i) (local.get $candCount))
            (i32.ge_u (local.get $count) (local.get $maxPatches))))
        (local.set $bedH (f64.load (i32.add (i32.const 0x1C00) (i32.mul (local.get $i) (i32.const 8)))))
        (if (i32.and
              (f64.eq (f64.sub (local.get $bedH) (local.get $bedH)) (f64.const 0))
              (f64.le (local.get $bedH) (local.get $maxBedM)))
          (then
            (local.set $cBase (i32.mul (local.get $i) (i32.const 64)))
            (local.set $sBase (i32.add (i32.const 0x2000) (i32.mul (local.get $count) (i32.const 56))))
            (local.set $worldS (f64.load offset=0 (local.get $cBase)))
            (local.set $worldU (f64.load offset=8 (local.get $cBase)))
            (local.set $depthGain (call $smoothstep (f64.const 0.5) (f64.const 4.0) (f64.neg (local.get $bedH))))

            (f64.store offset=0 (local.get $sBase) (local.get $worldS))
            (f64.store offset=8 (local.get $sBase) (local.get $worldU))
            (f64.store offset=16 (local.get $sBase) (f64.load offset=32 (local.get $cBase)))
            (f64.store offset=24 (local.get $sBase) (f64.load offset=40 (local.get $cBase)))
            (f64.store offset=32 (local.get $sBase) (call $detFloorMod (local.get $worldS) (f64.const 512)))
            (f64.store offset=40 (local.get $sBase) (call $detFloorMod (local.get $worldU) (f64.const 512)))
            (f64.store offset=48 (local.get $sBase)
              (call $clamp
                (f64.mul
                  (f64.mul (f64.load offset=48 (local.get $cBase)) (f64.load offset=56 (local.get $cBase)))
                  (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $depthGain))))
                (f64.const 0)
                (f64.const 1)))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $count)
  )

  ;; Step 3: Warm frame pack from CACHE_SLOTS_BUF into OUT_INST_BUF (8 * f32 per visible tile).
  (func (export "packGlitterFrame")
    (param $tileCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $circ f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $limit i32)
    (local $sBase i32)
    (local $oBase i32)
    (local $weight f64)

    (local.set $limit
      (select (local.get $tileCount) (i32.const 112) (i32.lt_u (local.get $tileCount) (i32.const 112))))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $limit)))
        (local.set $sBase (i32.add (i32.const 0x2000) (i32.mul (local.get $i) (i32.const 56))))
        (local.set $weight (f64.load offset=48 (local.get $sBase)))
        (if (f64.gt (local.get $weight) (f64.const 0.01))
          (then
            (local.set $oBase (i32.add (i32.const 0x4000) (i32.mul (local.get $visible) (i32.const 32))))
            (f32.store offset=0 (local.get $oBase)
              (f32.demote_f64
                (call $wrapDeltaS (local.get $wrappedCamS) (f64.load offset=0 (local.get $sBase)) (local.get $circ))))
            (f32.store offset=4 (local.get $oBase)
              (f32.demote_f64 (f64.sub (f64.load offset=8 (local.get $sBase)) (local.get $camU))))
            (f32.store offset=8 (local.get $oBase) (f32.demote_f64 (f64.load offset=16 (local.get $sBase))))
            (f32.store offset=12 (local.get $oBase) (f32.demote_f64 (f64.load offset=24 (local.get $sBase))))
            (f32.store offset=16 (local.get $oBase) (f32.demote_f64 (f64.load offset=32 (local.get $sBase))))
            (f32.store offset=20 (local.get $oBase) (f32.demote_f64 (f64.load offset=40 (local.get $sBase))))
            (f32.store offset=24 (local.get $oBase) (f32.demote_f64 (local.get $weight)))
            (f32.store offset=28 (local.get $oBase) (f32.const 0))
            (local.set $visible (i32.add (local.get $visible) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $visible)
  )
)

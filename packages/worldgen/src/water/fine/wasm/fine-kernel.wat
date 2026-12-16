;; Hand-written WebAssembly kernel for @arcward/worldgen nested fine drainage lattices
;; (`perf-worldgen-water-fine-wasm`, #1517).
;; Strictly <= 4,096 bytes with zero external imports for synchronous `new WebAssembly.Module`.
;;
;; Static data [0..16):
;;   [0..8)  DOWN_DI: i8[8] = [1, 1, 0, -1, -1, -1, 0, 1]
;;   [8..16) DOWN_DJ: i8[8] = [0, 1, 1, 1, 0, -1, -1, -1]
;; Caller dynamic buffers begin at byte offset >= 64.
(module
  (memory (export "mem") 1 32)
  (data (i32.const 0) "\01\01\00\ff\ff\ff\00\01\00\01\01\01\00\ff\ff\ff")

  ;; Exact @arcward/rng `hash2(seed32, x, y)` xxHash32 avalanche returning uint32 as i32.
  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (local.get $seed) (i32.const 0x165667b9)))
    (local.set $h (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $x) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.mul (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d))) (i32.const 17)) (i32.const 0x27d4eb2f)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; 4-lane fixed-width SIMD i32x4 xxHash32 avalanche matching $hash2 bit-for-bit.
  (func $lane4 (param $h v128) (param $v v128) (result v128)
    (local $t v128)
    (local.set $t (i32x4.add (local.get $h) (i32x4.mul (local.get $v) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (i32x4.mul
      (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
      (i32x4.splat (i32.const 0x27d4eb2f)))
  )

  (func $hash2_4 (param $seed i32) (param $x4 v128) (param $y4 v128) (result v128)
    (local $h v128)
    (local.set $h (i32x4.splat (i32.add (local.get $seed) (i32.const 0x165667b9))))
    (local.set $h (call $lane4 (local.get $h) (local.get $x4)))
    (local.set $h (call $lane4 (local.get $h) (local.get $y4)))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

  (func $floorModI (param $a i32) (param $n i32) (result i32)
    (local $r i32)
    (local.set $r (i32.rem_s (local.get $a) (local.get $n)))
    (if (i32.lt_s (local.get $r) (i32.const 0))
      (then (local.set $r (i32.add (local.get $r) (local.get $n))))
    )
    (local.get $r)
  )

  ;; Pass 1 (buildSubLattice post-ground): applies deterministic salt hash2 + smoothstep routing
  ;; noise across active cells, marks CELL_SEA (0x02) where ground <= seaLevelM, and fills tie[].
  (func (export "applySubNoiseAndSea")
    (param $nx i32)
    (param $ny i32)
    (param $netSeed i32)
    (param $subSeed i32)
    (param $half f64)
    (param $cellM f64)
    (param $routeStep f64)
    (param $routeAmp f64)
    (param $routePeriod i32)
    (param $seaLevelM f64)
    (param $originU f64)
    (param $parentCell i32)
    (param $colSwPtr i32)
    (param $colGiPtr i32)
    (param $flagsPtr i32)
    (param $groundPtr i32)
    (param $tiePtr i32)
    (result i32)

    (local $n i32)
    (local $idx i32)
    (local $i i32)
    (local $j i32)
    (local $rowOff i32)
    (local $u0 f64)
    (local $uC f64)
    (local $uSample f64)
    (local $gj i32)
    (local $y f64)
    (local $y0 i32)
    (local $y1 i32)
    (local $fy f64)
    (local $sy f64)
    (local $sw f64)
    (local $x f64)
    (local $x0 i32)
    (local $x0m i32)
    (local $x1m i32)
    (local $fx f64)
    (local $sx f64)
    (local $routeSeed i32)
    (local $tieSeed i32)
    (local $a f64)
    (local $b2 f64)
    (local $noise f64)
    (local $h f64)
    (local $gOff i32)
    (local $seaCount i32)
    (local $vPar v128)
    (local $yVec v128)
    (local $xVec v128)
    (local $h4 v128)
    (local $vLo v128)
    (local $vHi v128)
    (local $ab2 v128)
    (local $vUnitScale v128)
    (local $vOne2 v128)

    (local.set $n (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $routeSeed (i32.xor (local.get $netSeed) (i32.const 0x5a5a)))
    (local.set $tieSeed (i32.xor (local.get $subSeed) (i32.const 0x74696521)))
    (local.set $seaCount (i32.const 0))
    (local.set $vUnitScale (f64x2.splat (f64.const 4.656612873077393e-10)))
    (local.set $vOne2 (f64x2.splat (f64.const 1.0)))

    ;; Fill tie[] deterministically across all n cells in 4-lane i32x4 SIMD + scalar tail.
    (local.set $idx (i32.const 0))
    (local.set $vPar (i32x4.splat (local.get $parentCell)))
    (block $tieVecDone
      (loop $tieVecLoop
        (br_if $tieVecDone (i32.gt_s (i32.add (local.get $idx) (i32.const 4)) (local.get $n)))
        (v128.store
          (i32.add (local.get $tiePtr) (i32.shl (local.get $idx) (i32.const 2)))
          (call $hash2_4
            (local.get $tieSeed)
            (i32x4.add (i32x4.splat (local.get $idx)) (v128.const i32x4 0 1 2 3))
            (local.get $vPar)))
        (local.set $idx (i32.add (local.get $idx) (i32.const 4)))
        (br $tieVecLoop)
      )
    )
    (block $tieTailDone
      (loop $tieTailLoop
        (br_if $tieTailDone (i32.ge_s (local.get $idx) (local.get $n)))
        (i32.store
          (i32.add (local.get $tiePtr) (i32.shl (local.get $idx) (i32.const 2)))
          (call $hash2 (local.get $tieSeed) (local.get $idx) (local.get $parentCell)))
        (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
        (br $tieTailLoop)
      )
    )

    ;; Apply subRouteNoise + 512m salt + SEA_LEVEL_M flag for rows overlapping [-half, half].
    (local.set $j (i32.const 0))
    (loop $rowLoop
      (local.set $u0 (f64.add (local.get $originU) (f64.mul (f64.convert_i32_s (local.get $j)) (local.get $cellM))))
      (if (i32.and
            (f64.gt (f64.add (local.get $u0) (local.get $cellM)) (f64.neg (local.get $half)))
            (f64.lt (local.get $u0) (local.get $half)))
        (then
          (local.set $uC (f64.add (local.get $u0) (f64.mul (f64.const 0.5) (local.get $cellM))))
          (local.set $uSample (f64.min (local.get $half) (f64.max (f64.neg (local.get $half)) (local.get $uC))))
          (local.set $gj (i32.trunc_f64_s (f64.floor (f64.div (local.get $uSample) (f64.const 512.0)))))

          (local.set $y (f64.div (local.get $uSample) (local.get $routeStep)))
          (local.set $y0 (i32.trunc_f64_s (f64.floor (local.get $y))))
          (local.set $y1 (i32.add (local.get $y0) (i32.const 1)))
          (local.set $yVec (i32x4.replace_lane 1 (i32x4.replace_lane 3 (i32x4.splat (local.get $y0)) (local.get $y1)) (local.get $y1)))
          (local.set $fy (f64.sub (local.get $y) (f64.convert_i32_s (local.get $y0))))
          (local.set $sy (f64.mul (f64.mul (local.get $fy) (local.get $fy)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fy)))))

          (local.set $rowOff (i32.mul (local.get $j) (local.get $nx)))
          (local.set $i (i32.const 0))
          (loop $colLoop
            (local.set $idx (i32.add (local.get $rowOff) (local.get $i)))
            (local.set $sw (f64.load (i32.add (local.get $colSwPtr) (i32.shl (local.get $i) (i32.const 3)))))

            (local.set $x (f64.div (local.get $sw) (local.get $routeStep)))
            (local.set $x0 (i32.trunc_f64_s (f64.floor (local.get $x))))
            (local.set $fx (f64.sub (local.get $x) (f64.convert_i32_s (local.get $x0))))
            (local.set $sx (f64.mul (f64.mul (local.get $fx) (local.get $fx)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fx)))))

            (local.set $x0m (call $floorModI (local.get $x0) (local.get $routePeriod)))
            (local.set $x1m (call $floorModI (i32.add (local.get $x0) (i32.const 1)) (local.get $routePeriod)))

            (local.set $xVec (i32x4.replace_lane 2 (i32x4.replace_lane 3 (i32x4.splat (local.get $x0m)) (local.get $x1m)) (local.get $x1m)))
            (local.set $h4 (call $hash2_4 (local.get $routeSeed) (local.get $xVec) (local.get $yVec)))
            (local.set $vLo
              (f64x2.sub
                (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $h4)) (local.get $vUnitScale))
                (local.get $vOne2)))
            (local.set $vHi
              (f64x2.sub
                (f64x2.mul
                  (f64x2.convert_low_i32x4_u (i64x2.replace_lane 0 (local.get $h4) (i64x2.extract_lane 1 (local.get $h4))))
                  (local.get $vUnitScale))
                (local.get $vOne2)))
            (local.set $ab2 (f64x2.add (local.get $vLo) (f64x2.mul (f64x2.sub (local.get $vHi) (local.get $vLo)) (f64x2.splat (local.get $sx)))))
            (local.set $a (f64x2.extract_lane 0 (local.get $ab2)))
            (local.set $b2 (f64x2.extract_lane 1 (local.get $ab2)))
            (local.set $noise (f64.mul (f64.add (local.get $a) (f64.mul (f64.sub (local.get $b2) (local.get $a)) (local.get $sy))) (local.get $routeAmp)))

            (local.set $gOff (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3))))
            (local.set $h
              (f64.add
                (f64.add
                  (f64.load (local.get $gOff))
                  (f64.mul
                    (f64.sub
                      (f64.mul
                        (f64.convert_i32_u
                          (call $hash2
                            (local.get $netSeed)
                            (i32.load (i32.add (local.get $colGiPtr) (i32.shl (local.get $i) (i32.const 2))))
                            (local.get $gj)))
                        (f64.const 2.3283064365386963e-10))
                      (f64.const 0.5))
                    (f64.const 0.5)))
                (local.get $noise)))
            (f64.store (local.get $gOff) (local.get $h))
            (if (f64.le (local.get $h) (local.get $seaLevelM))
              (then
                ;; CELL_IN (1) | CELL_SEA (2) = 3
                (i32.store8 (i32.add (local.get $flagsPtr) (local.get $idx)) (i32.const 3))
                (local.set $seaCount (i32.add (local.get $seaCount) (i32.const 1)))
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $colLoop (i32.lt_s (local.get $i) (local.get $nx)))
          )
        )
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $rowLoop (i32.lt_s (local.get $j) (local.get $ny)))
    )
    (local.get $seaCount)
  )

  ;; Helper: min-heap comparator heapKeys[a] < heapKeys[b], tie-broken by tie[id] then id.
  (func $heapLess
    (param $a i32) (param $b i32)
    (param $heapKeysPtr i32) (param $heapIdsPtr i32) (param $tiePtr i32)
    (result i32)
    (local $ka f64) (local $kb f64)
    (local $ia i32) (local $ib i32)
    (local $ta i32) (local $tb i32)
    (local.set $ka (f64.load (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $a) (i32.const 3)))))
    (local.set $kb (f64.load (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $b) (i32.const 3)))))
    (if (f64.ne (local.get $ka) (local.get $kb))
      (then (return (f64.lt (local.get $ka) (local.get $kb))))
    )
    (local.set $ia (i32.load (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $a) (i32.const 2)))))
    (local.set $ib (i32.load (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $b) (i32.const 2)))))
    (local.set $ta (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ia) (i32.const 2)))))
    (local.set $tb (i32.load (i32.add (local.get $tiePtr) (i32.shl (local.get $ib) (i32.const 2)))))
    (if (i32.lt_u (local.get $ta) (local.get $tb)) (then (return (i32.const 1))))
    (i32.and (i32.eq (local.get $ta) (local.get $tb)) (i32.lt_s (local.get $ia) (local.get $ib)))
  )

  (func $heapSwap (param $a i32) (param $b i32) (param $heapKeysPtr i32) (param $heapIdsPtr i32)
    (local $ak i32) (local $bk i32) (local $ad i32) (local $bd i32)
    (local $tmpK f64) (local $tmpId i32)
    (local.set $ak (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $a) (i32.const 3))))
    (local.set $bk (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $b) (i32.const 3))))
    (local.set $tmpK (f64.load (local.get $ak)))
    (f64.store (local.get $ak) (f64.load (local.get $bk)))
    (f64.store (local.get $bk) (local.get $tmpK))
    (local.set $ad (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $a) (i32.const 2))))
    (local.set $bd (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $b) (i32.const 2))))
    (local.set $tmpId (i32.load (local.get $ad)))
    (i32.store (local.get $ad) (i32.load (local.get $bd)))
    (i32.store (local.get $bd) (local.get $tmpId))
  )

  ;; Pass 2: Priority-Flood + closed basin search.
  ;; `initSeedIds` contains pre-sorted outlet ids to push in canonical order before flooding.
  ;; Writes [orderLength, lakeOutletLen, basinCount] into outCountsPtr (3 x i32).
  (func (export "floodSubLattice")
    (param $nx i32)
    (param $ny i32)
    (param $hasParentLake i32)
    (param $initCount i32)
    (param $initLakeOutLen i32)
    (param $initIdsPtr i32)
    (param $flagsPtr i32)
    (param $downPtr i32)
    (param $groundPtr i32)
    (param $levelPtr i32)
    (param $lakeRawPtr i32)
    (param $visitedPtr i32)
    (param $tiePtr i32)
    (param $heapKeysPtr i32)
    (param $heapIdsPtr i32)
    (param $orderPtr i32)
    (param $lakeOutletPtr i32)
    (param $basinsPtr i32)
    (param $outCountsPtr i32)

    (local $n i32)
    (local $heapLen i32)
    (local $orderLen i32)
    (local $lakeOutLen i32)
    (local $basinCount i32)
    (local $idx i32)
    (local $id i32)
    (local $key f64)
    (local $cur i32)
    (local $parent i32)
    (local $p i32)
    (local $l i32)
    (local $r i32)
    (local $m i32)
    (local $pi i32)
    (local $pj i32)
    (local $lp f64)
    (local $d i32)
    (local $ni i32)
    (local $nj i32)
    (local $k i32)
    (local $gk f64)
    (local $lk i32)
    (local $seed i32)
    (local $seedG f64)
    (local $startOrder i32)

    (local.set $n (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $heapLen (i32.const 0))
    (local.set $orderLen (i32.const 0))
    (local.set $lakeOutLen (local.get $initLakeOutLen))
    (local.set $basinCount (i32.const 0))

    ;; Push initial outlet ids in exact canonical order:
    (local.set $idx (i32.const 0))
    (if (i32.gt_s (local.get $initCount) (i32.const 0))
      (then
        (loop $seedPushLoop
          (local.set $id (i32.load (i32.add (local.get $initIdsPtr) (i32.shl (local.get $idx) (i32.const 2)))))
          (local.set $key (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $id) (i32.const 3)))))
          (local.set $cur (local.get $heapLen))
          (local.set $heapLen (i32.add (local.get $heapLen) (i32.const 1)))
          (f64.store (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $cur) (i32.const 3))) (local.get $key))
          (i32.store (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $cur) (i32.const 2))) (local.get $id))
          (block $siftDone
            (loop $siftUp
              (br_if $siftDone (i32.le_s (local.get $cur) (i32.const 0)))
              (local.set $parent (i32.shr_s (i32.sub (local.get $cur) (i32.const 1)) (i32.const 1)))
              (br_if $siftDone
                (i32.eqz (call $heapLess (local.get $cur) (local.get $parent) (local.get $heapKeysPtr) (local.get $heapIdsPtr) (local.get $tiePtr))))
              (call $heapSwap (local.get $cur) (local.get $parent) (local.get $heapKeysPtr) (local.get $heapIdsPtr))
              (local.set $cur (local.get $parent))
              (br $siftUp)
            )
          )
          (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
          (br_if $seedPushLoop (i32.lt_s (local.get $idx) (local.get $initCount)))
        )
      )
    )

    ;; Outer closed-basin loop: first iteration floods open outlets (seed=-1), subsequent iterations
    ;; pick minimum-ground unvisited CELL_IN seed if any closed basin remains.
    (block $allDone
      (loop $basinLoop
        ;; Flood while heapLen > 0
        (block $floodDone
          (loop $floodLoop
            (br_if $floodDone (i32.le_s (local.get $heapLen) (i32.const 0)))
            (local.set $p (i32.load (local.get $heapIdsPtr)))
            (local.set $heapLen (i32.sub (local.get $heapLen) (i32.const 1)))
            (if (i32.gt_s (local.get $heapLen) (i32.const 0))
              (then
                (f64.store (local.get $heapKeysPtr)
                  (f64.load (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $heapLen) (i32.const 3)))))
                (i32.store (local.get $heapIdsPtr)
                  (i32.load (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $heapLen) (i32.const 2)))))
                (local.set $cur (i32.const 0))
                (block $downDone
                  (loop $siftDown
                    (local.set $l (i32.add (i32.shl (local.get $cur) (i32.const 1)) (i32.const 1)))
                    (local.set $r (i32.add (local.get $l) (i32.const 1)))
                    (local.set $m (local.get $cur))
                    (if (i32.lt_s (local.get $l) (local.get $heapLen))
                      (then
                        (if (call $heapLess (local.get $l) (local.get $m) (local.get $heapKeysPtr) (local.get $heapIdsPtr) (local.get $tiePtr))
                          (then (local.set $m (local.get $l)))
                        )
                      )
                    )
                    (if (i32.lt_s (local.get $r) (local.get $heapLen))
                      (then
                        (if (call $heapLess (local.get $r) (local.get $m) (local.get $heapKeysPtr) (local.get $heapIdsPtr) (local.get $tiePtr))
                          (then (local.set $m (local.get $r)))
                        )
                      )
                    )
                    (br_if $downDone (i32.eq (local.get $m) (local.get $cur)))
                    (call $heapSwap (local.get $cur) (local.get $m) (local.get $heapKeysPtr) (local.get $heapIdsPtr))
                    (local.set $cur (local.get $m))
                    (br $siftDown)
                  )
                )
              )
            )

            (i32.store (i32.add (local.get $orderPtr) (i32.shl (local.get $orderLen) (i32.const 2))) (local.get $p))
            (local.set $orderLen (i32.add (local.get $orderLen) (i32.const 1)))
            (local.set $pi (i32.rem_s (local.get $p) (local.get $nx)))
            (local.set $pj (i32.div_s (i32.sub (local.get $p) (local.get $pi)) (local.get $nx)))
            (local.set $lp (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $p) (i32.const 3)))))

            (local.set $d (i32.const 0))
            (loop $dirLoop
              (local.set $ni (i32.add (local.get $pi) (i32.load8_s (local.get $d))))
              (local.set $nj (i32.add (local.get $pj) (i32.load8_s (i32.add (local.get $d) (i32.const 8)))))
              (if (i32.and
                    (i32.and (i32.ge_s (local.get $ni) (i32.const 0)) (i32.lt_s (local.get $ni) (local.get $nx)))
                    (i32.and (i32.ge_s (local.get $nj) (i32.const 0)) (i32.lt_s (local.get $nj) (local.get $ny))))
                (then
                  (local.set $k (i32.add (i32.mul (local.get $nj) (local.get $nx)) (local.get $ni)))
                  (if (i32.and
                        (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $k))))
                        (i32.ne (i32.and (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $k))) (i32.const 1)) (i32.const 0)))
                    (then
                      (i32.store8 (i32.add (local.get $visitedPtr) (local.get $k)) (i32.const 1))
                      (i32.store8 (i32.add (local.get $downPtr) (local.get $k)) (i32.and (i32.add (local.get $d) (i32.const 4)) (i32.const 7)))
                      (local.set $gk (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $k) (i32.const 3)))))
                      (if (f64.lt (local.get $gk) (local.get $lp))
                        (then
                          (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3))) (local.get $lp))
                          (local.set $lk (i32.load (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $p) (i32.const 2)))))
                          (if (i32.or
                                (i32.lt_s (local.get $lk) (i32.const 0))
                                (i32.and (i32.ne (local.get $hasParentLake) (i32.const 0)) (i32.eq (local.get $lk) (i32.const 0))))
                            (then
                              (local.set $lk (local.get $lakeOutLen))
                              (i32.store (i32.add (local.get $lakeOutletPtr) (i32.shl (local.get $lk) (i32.const 2))) (local.get $p))
                              (local.set $lakeOutLen (i32.add (local.get $lakeOutLen) (i32.const 1)))
                            )
                          )
                          (i32.store (i32.add (local.get $lakeRawPtr) (i32.shl (local.get $k) (i32.const 2))) (local.get $lk))
                          (local.set $key (local.get $lp))
                        )
                        (else
                          (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3))) (local.get $gk))
                          (local.set $key (local.get $gk))
                        )
                      )
                      ;; Push (key, k)
                      (local.set $cur (local.get $heapLen))
                      (local.set $heapLen (i32.add (local.get $heapLen) (i32.const 1)))
                      (f64.store (i32.add (local.get $heapKeysPtr) (i32.shl (local.get $cur) (i32.const 3))) (local.get $key))
                      (i32.store (i32.add (local.get $heapIdsPtr) (i32.shl (local.get $cur) (i32.const 2))) (local.get $k))
                      (block $pSiftDone
                        (loop $pSiftUp
                          (br_if $pSiftDone (i32.le_s (local.get $cur) (i32.const 0)))
                          (local.set $parent (i32.shr_s (i32.sub (local.get $cur) (i32.const 1)) (i32.const 1)))
                          (br_if $pSiftDone
                            (i32.eqz (call $heapLess (local.get $cur) (local.get $parent) (local.get $heapKeysPtr) (local.get $heapIdsPtr) (local.get $tiePtr))))
                          (call $heapSwap (local.get $cur) (local.get $parent) (local.get $heapKeysPtr) (local.get $heapIdsPtr))
                          (local.set $cur (local.get $parent))
                          (br $pSiftUp)
                        )
                      )
                    )
                  )
                )
              )
              (local.set $d (i32.add (local.get $d) (i32.const 1)))
              (br_if $dirLoop (i32.lt_s (local.get $d) (i32.const 8)))
            )
            (br $floodLoop)
          )
        )

        ;; If we just finished a closed basin flood, record {start, end, seed} now.
        (if (i32.gt_s (local.get $basinCount) (i32.const 0))
          (then
            (local.set $d (i32.add (local.get $basinsPtr) (i32.mul (i32.sub (local.get $basinCount) (i32.const 1)) (i32.const 12))))
            (i32.store (i32.add (local.get $d) (i32.const 4)) (local.get $orderLen))
          )
        )

        ;; Scan for minimum ground unvisited CELL_IN cell to start next closed basin.
        (local.set $seed (i32.const -1))
        (local.set $seedG (f64.const 0.0))
        (local.set $idx (i32.const 0))
        (loop $seedScan
          (if (i32.and
                (i32.eqz (i32.load8_u (i32.add (local.get $visitedPtr) (local.get $idx))))
                (i32.ne (i32.and (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))) (i32.const 1)) (i32.const 0)))
            (then
              (local.set $gk (f64.load (i32.add (local.get $groundPtr) (i32.shl (local.get $idx) (i32.const 3)))))
              (if (i32.or (i32.lt_s (local.get $seed) (i32.const 0)) (f64.lt (local.get $gk) (local.get $seedG)))
                (then
                  (local.set $seed (local.get $idx))
                  (local.set $seedG (local.get $gk))
                )
              )
            )
          )
          (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
          (br_if $seedScan (i32.lt_s (local.get $idx) (local.get $n)))
        )

        (br_if $allDone (i32.lt_s (local.get $seed) (i32.const 0)))

        (i32.store8 (i32.add (local.get $visitedPtr) (local.get $seed)) (i32.const 1))
        (f64.store (i32.add (local.get $levelPtr) (i32.shl (local.get $seed) (i32.const 3))) (local.get $seedG))
        (i32.store8
          (i32.add (local.get $flagsPtr) (local.get $seed))
          (i32.or (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $seed))) (i32.const 128)))
        (local.set $startOrder (local.get $orderLen))
        (local.set $d (i32.add (local.get $basinsPtr) (i32.mul (local.get $basinCount) (i32.const 12))))
        (i32.store (local.get $d) (local.get $startOrder))
        (i32.store (i32.add (local.get $d) (i32.const 8)) (local.get $seed))
        (local.set $basinCount (i32.add (local.get $basinCount) (i32.const 1)))

        (f64.store (local.get $heapKeysPtr) (local.get $seedG))
        (i32.store (local.get $heapIdsPtr) (local.get $seed))
        (local.set $heapLen (i32.const 1))
        (br $basinLoop)
      )
    )

    (i32.store (local.get $outCountsPtr) (local.get $orderLen))
    (i32.store (i32.add (local.get $outCountsPtr) (i32.const 4)) (local.get $lakeOutLen))
    (i32.store (i32.add (local.get $outCountsPtr) (i32.const 8)) (local.get $basinCount))
  )

  ;; Pass 3: enforces f32 monotonicity on level32[] and accumulates upstream discharge/area
  ;; in reverse topological order.
  (func (export "propagateLevelsAndFlow")
    (param $nx i32)
    (param $ny i32)
    (param $orderLen i32)
    (param $downPtr i32)
    (param $orderPtr i32)
    (param $levelPtr i32)
    (param $level32Ptr i32)
    (param $qPtr i32)
    (param $qExtPtr i32)
    (param $qPerennialPtr i32)
    (param $areaPtr i32)

    (local $n i32)
    (local $k i32)
    (local $c i32)
    (local $code i32)
    (local $d i32)
    (local $ci i32)
    (local $cj i32)
    (local $di i32)
    (local $dj i32)
    (local $bn1 i32)
    (local $z v128)
    (local $lc f32)
    (local $ld f32)

    (local.set $n (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $k (i32.const 0))
    (block $dVecDone
      (loop $dVecLoop
        (br_if $dVecDone (i32.gt_s (i32.add (local.get $k) (i32.const 2)) (local.get $n)))
        (i64.store
          (i32.add (local.get $level32Ptr) (i32.shl (local.get $k) (i32.const 2)))
          (i64x2.extract_lane 0
            (f32x4.demote_f64x2_zero
              (v128.load (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3)))))))
        (local.set $k (i32.add (local.get $k) (i32.const 2)))
        (br $dVecLoop)
      )
    )
    (if (i32.lt_s (local.get $k) (local.get $n))
      (then
        (f32.store (i32.add (local.get $level32Ptr) (i32.shl (local.get $k) (i32.const 2)))
          (f32.demote_f64 (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $k) (i32.const 3))))))
      )
    )

    (if (i32.gt_s (local.get $orderLen) (i32.const 0))
      (then
        (local.set $k (i32.sub (local.get $orderLen) (i32.const 1)))
        (loop $revLoop
          (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $k) (i32.const 2)))))
          (local.set $code (i32.load8_u (i32.add (local.get $downPtr) (local.get $c))))
          (if (i32.lt_s (local.get $code) (i32.const 8))
            (then
              (local.set $ci (i32.rem_s (local.get $c) (local.get $nx)))
              (local.set $cj (i32.div_s (i32.sub (local.get $c) (local.get $ci)) (local.get $nx)))
              (local.set $di (i32.add (local.get $ci) (i32.load8_s (local.get $code))))
              (local.set $dj (i32.add (local.get $cj) (i32.load8_s (i32.add (local.get $code) (i32.const 8)))))
              (if (i32.and
                    (i32.and (i32.ge_s (local.get $di) (i32.const 0)) (i32.lt_s (local.get $di) (local.get $nx)))
                    (i32.and (i32.ge_s (local.get $dj) (i32.const 0)) (i32.lt_s (local.get $dj) (local.get $ny))))
                (then
                  (local.set $d (i32.add (i32.mul (local.get $dj) (local.get $nx)) (local.get $di)))
                  (local.set $lc (f32.load (i32.add (local.get $level32Ptr) (i32.shl (local.get $c) (i32.const 2)))))
                  (local.set $ld (f32.load (i32.add (local.get $level32Ptr) (i32.shl (local.get $d) (i32.const 2)))))
                  (if (f32.gt (local.get $ld) (local.get $lc))
                    (then (f32.store (i32.add (local.get $level32Ptr) (i32.shl (local.get $d) (i32.const 2))) (local.get $lc)))
                  )
                  ;; Accumulate q, qExt, qPerennial, area downstream
                  (f64.store (i32.add (local.get $qPtr) (i32.shl (local.get $d) (i32.const 3)))
                    (f64.add
                      (f64.load (i32.add (local.get $qPtr) (i32.shl (local.get $d) (i32.const 3))))
                      (f64.load (i32.add (local.get $qPtr) (i32.shl (local.get $c) (i32.const 3))))))
                  (f64.store (i32.add (local.get $qExtPtr) (i32.shl (local.get $d) (i32.const 3)))
                    (f64.add
                      (f64.load (i32.add (local.get $qExtPtr) (i32.shl (local.get $d) (i32.const 3))))
                      (f64.load (i32.add (local.get $qExtPtr) (i32.shl (local.get $c) (i32.const 3))))))
                  (f64.store (i32.add (local.get $qPerennialPtr) (i32.shl (local.get $d) (i32.const 3)))
                    (f64.add
                      (f64.load (i32.add (local.get $qPerennialPtr) (i32.shl (local.get $d) (i32.const 3))))
                      (f64.load (i32.add (local.get $qPerennialPtr) (i32.shl (local.get $c) (i32.const 3))))))
                  (i32.store (i32.add (local.get $areaPtr) (i32.shl (local.get $d) (i32.const 2)))
                    (i32.add
                      (i32.load (i32.add (local.get $areaPtr) (i32.shl (local.get $d) (i32.const 2))))
                      (i32.load (i32.add (local.get $areaPtr) (i32.shl (local.get $c) (i32.const 2))))))
                )
              )
            )
          )
          (local.set $k (i32.sub (local.get $k) (i32.const 1)))
          (br_if $revLoop (i32.ge_s (local.get $k) (i32.const 0)))
        )
      )
    )
  )

  ;; Pass 4 (carve.ts): builds CSR halo buckets for fine river segments and 2x2 lakeNear mask.
  (func (export "buildCarveBucketsAndLakeNear")
    (param $nx i32)
    (param $ny i32)
    (param $count i32)
    (param $pad i32)
    (param $cellM f64)
    (param $axPtr i32)
    (param $ayPtr i32)
    (param $bxPtr i32)
    (param $byPtr i32)
    (param $reachPtr i32)
    (param $bucketStartPtr i32)
    (param $bucketItemsPtr i32)
    (param $fillScratchPtr i32)
    (param $lakeIdxPtr i32)
    (param $lakeNearPtr i32)

    (local $bnx i32)
    (local $bny i32)
    (local $bn i32)
    (local $i i32)
    (local $j i32)
    (local $k i32)
    (local $x0 i32)
    (local $x1 i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $r f64)
    (local $va f64)
    (local $vb f64)
    (local $cell i32)
    (local $at i32)
    (local $any i32)
    (local $di i32)
    (local $dj i32)
    (local $bn1 i32)
    (local $z v128)

    ;; 1. 2x2 lakeNear mask
    (local.set $j (i32.const 0))
    (loop $lnRow
      (local.set $i (i32.const 0))
      (loop $lnCol
        (local.set $any (i32.const 0))
        (local.set $dj (i32.const 0))
        (block $lnDone
          (loop $lnDj
            (local.set $di (i32.const 0))
            (loop $lnDi
              (if (i32.and
                    (i32.lt_s (i32.add (local.get $i) (local.get $di)) (local.get $nx))
                    (i32.lt_s (i32.add (local.get $j) (local.get $dj)) (local.get $ny)))
                (then
                  (if (i32.ne
                        (i32.load16_u
                          (i32.add (local.get $lakeIdxPtr)
                            (i32.shl (i32.add (i32.mul (i32.add (local.get $j) (local.get $dj)) (local.get $nx)) (i32.add (local.get $i) (local.get $di))) (i32.const 1))))
                        (i32.const 0xffff))
                    (then
                      (local.set $any (i32.const 1))
                      (br $lnDone)
                    )
                  )
                )
              )
              (local.set $di (i32.add (local.get $di) (i32.const 1)))
              (br_if $lnDi (i32.le_s (local.get $di) (i32.const 1)))
            )
            (local.set $dj (i32.add (local.get $dj) (i32.const 1)))
            (br_if $lnDj (i32.le_s (local.get $dj) (i32.const 1)))
          )
        )
        (i32.store8 (i32.add (local.get $lakeNearPtr) (i32.add (i32.mul (local.get $j) (local.get $nx)) (local.get $i))) (local.get $any))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $lnCol (i32.lt_s (local.get $i) (local.get $nx)))
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $lnRow (i32.lt_s (local.get $j) (local.get $ny)))
    )

    ;; 2. CSR halo buckets
    (local.set $bnx (i32.add (local.get $nx) (i32.shl (local.get $pad) (i32.const 1))))
    (local.set $bny (i32.add (local.get $ny) (i32.shl (local.get $pad) (i32.const 1))))
    (local.set $bn (i32.mul (local.get $bnx) (local.get $bny)))

    (local.set $k (i32.const 0))
    (local.set $bn1 (i32.add (local.get $bn) (i32.const 1)))
    (local.set $z (v128.const i64x2 0 0))
    (block $zVecDone
      (loop $zVecLoop
        (br_if $zVecDone (i32.gt_s (i32.add (local.get $k) (i32.const 4)) (local.get $bn1)))
        (v128.store (i32.add (local.get $bucketStartPtr) (i32.shl (local.get $k) (i32.const 2))) (local.get $z))
        (local.set $k (i32.add (local.get $k) (i32.const 4)))
        (br $zVecLoop)
      )
    )
    (block $zTailDone
      (loop $zTailLoop
        (br_if $zTailDone (i32.ge_s (local.get $k) (local.get $bn1)))
        (i32.store (i32.add (local.get $bucketStartPtr) (i32.shl (local.get $k) (i32.const 2))) (i32.const 0))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $zTailLoop)
      )
    )
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))

    (local.set $i (i32.const 0))
    (loop $histLoop
      (local.set $r (f64.load (i32.add (local.get $reachPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $va (f64.load (i32.add (local.get $axPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $vb (f64.load (i32.add (local.get $bxPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $x0 (i32.trunc_f64_s (f64.floor (f64.div (f64.sub (f64.min (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (local.set $x1 (i32.trunc_f64_s (f64.floor (f64.div (f64.add (f64.max (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (if (i32.lt_s (local.get $x0) (i32.sub (i32.const 0) (local.get $pad))) (then (local.set $x0 (i32.sub (i32.const 0) (local.get $pad)))))
      (if (i32.gt_s (local.get $x1) (i32.sub (i32.add (local.get $nx) (local.get $pad)) (i32.const 1))) (then (local.set $x1 (i32.sub (i32.add (local.get $nx) (local.get $pad)) (i32.const 1)))))

      (local.set $va (f64.load (i32.add (local.get $ayPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $vb (f64.load (i32.add (local.get $byPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $y0 (i32.trunc_f64_s (f64.floor (f64.div (f64.sub (f64.min (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (local.set $y1 (i32.trunc_f64_s (f64.floor (f64.div (f64.add (f64.max (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (if (i32.lt_s (local.get $y0) (i32.sub (i32.const 0) (local.get $pad))) (then (local.set $y0 (i32.sub (i32.const 0) (local.get $pad)))))
      (if (i32.gt_s (local.get $y1) (i32.sub (i32.add (local.get $ny) (local.get $pad)) (i32.const 1))) (then (local.set $y1 (i32.sub (i32.add (local.get $ny) (local.get $pad)) (i32.const 1)))))

      (local.set $j (local.get $y0))
      (loop $hRow
        (local.set $k (local.get $x0))
        (loop $hCol
          (local.set $at (i32.add (i32.add (i32.mul (i32.add (local.get $j) (local.get $pad)) (local.get $bnx)) (i32.add (local.get $k) (local.get $pad))) (i32.const 1)))
          (local.set $cell (i32.add (local.get $bucketStartPtr) (i32.shl (local.get $at) (i32.const 2))))
          (i32.store (local.get $cell) (i32.add (i32.load (local.get $cell)) (i32.const 1)))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br_if $hCol (i32.le_s (local.get $k) (local.get $x1)))
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br_if $hRow (i32.le_s (local.get $j) (local.get $y1)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $histLoop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Prefix sum + copy into fillScratch
    (local.set $k (i32.const 0))
    (i32.store (local.get $fillScratchPtr) (i32.const 0))
    (loop $prefLoop
      (local.set $at (i32.add (i32.load (i32.add (local.get $bucketStartPtr) (i32.shl (i32.add (local.get $k) (i32.const 1)) (i32.const 2))))
                              (i32.load (i32.add (local.get $bucketStartPtr) (i32.shl (local.get $k) (i32.const 2))))))
      (i32.store (i32.add (local.get $bucketStartPtr) (i32.shl (i32.add (local.get $k) (i32.const 1)) (i32.const 2))) (local.get $at))
      (i32.store (i32.add (local.get $fillScratchPtr) (i32.shl (i32.add (local.get $k) (i32.const 1)) (i32.const 2))) (local.get $at))
      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $prefLoop (i32.lt_s (local.get $k) (local.get $bn)))
    )

    ;; Scatter items into bucketItems
    (local.set $i (i32.const 0))
    (loop $scatLoop
      (local.set $r (f64.load (i32.add (local.get $reachPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $va (f64.load (i32.add (local.get $axPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $vb (f64.load (i32.add (local.get $bxPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $x0 (i32.trunc_f64_s (f64.floor (f64.div (f64.sub (f64.min (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (local.set $x1 (i32.trunc_f64_s (f64.floor (f64.div (f64.add (f64.max (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (if (i32.lt_s (local.get $x0) (i32.sub (i32.const 0) (local.get $pad))) (then (local.set $x0 (i32.sub (i32.const 0) (local.get $pad)))))
      (if (i32.gt_s (local.get $x1) (i32.sub (i32.add (local.get $nx) (local.get $pad)) (i32.const 1))) (then (local.set $x1 (i32.sub (i32.add (local.get $nx) (local.get $pad)) (i32.const 1)))))

      (local.set $va (f64.load (i32.add (local.get $ayPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $vb (f64.load (i32.add (local.get $byPtr) (i32.shl (local.get $i) (i32.const 3)))))
      (local.set $y0 (i32.trunc_f64_s (f64.floor (f64.div (f64.sub (f64.min (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (local.set $y1 (i32.trunc_f64_s (f64.floor (f64.div (f64.add (f64.max (local.get $va) (local.get $vb)) (local.get $r)) (local.get $cellM)))))
      (if (i32.lt_s (local.get $y0) (i32.sub (i32.const 0) (local.get $pad))) (then (local.set $y0 (i32.sub (i32.const 0) (local.get $pad)))))
      (if (i32.gt_s (local.get $y1) (i32.sub (i32.add (local.get $ny) (local.get $pad)) (i32.const 1))) (then (local.set $y1 (i32.sub (i32.add (local.get $ny) (local.get $pad)) (i32.const 1)))))

      (local.set $j (local.get $y0))
      (loop $sRow
        (local.set $k (local.get $x0))
        (loop $sCol
          (local.set $at (i32.add (i32.mul (i32.add (local.get $j) (local.get $pad)) (local.get $bnx)) (i32.add (local.get $k) (local.get $pad))))
          (local.set $cell (i32.load (i32.add (local.get $fillScratchPtr) (i32.shl (local.get $at) (i32.const 2)))))
          (i32.store (i32.add (local.get $bucketItemsPtr) (i32.shl (local.get $cell) (i32.const 2))) (local.get $i))
          (i32.store (i32.add (local.get $fillScratchPtr) (i32.shl (local.get $at) (i32.const 2))) (i32.add (local.get $cell) (i32.const 1)))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br_if $sCol (i32.le_s (local.get $k) (local.get $x1)))
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br_if $sRow (i32.le_s (local.get $j) (local.get $y1)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $scatLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
  )
)

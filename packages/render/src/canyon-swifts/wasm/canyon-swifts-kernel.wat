;; Zero-import <= 4,096 B WAT/WASM placement kernel for @arcward/render `canyon-swifts`.
;; Fixed 2-page static linear memory (131,072 B), 0 imports, static memory only, synchronous compilation.
;;
;; Memory map (131,072 B):
;;   0..27,647     recordsF64[288 * 12] (96 B/record: [absS, u, altHM, orbitRadiusM, wallTanS,
;;                                       wallTanU, wingspanM, phase, circuitMode, speedDir, variant, 0])
;;   28,672..29,823 sortIdxI32[288]     (1,152 B)
;;   30,720..31,871 sortDistSqF32[288]  (1,152 B; matches TS Float32Array sortDistSq)
;;   32,768..39,679 outF32[144 * 12]    (6,912 B; 48 B/instance AoS GPU stride)

(module
  (memory (export "mem") 2 2)

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $n))))
    )
    (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $wrap_delta_s (param $fromS f64) (param $toS f64) (param $circ f64) (result f64)
    (local $d f64)
    (local.set $d (call $floor_mod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $circ)))
    (if (f64.gt (local.get $d) (f64.mul (f64.const 0.5) (local.get $circ)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circ))))
    )
    (local.get $d)
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0))))
    (if (f64.le (local.get $t) (f64.const 0.0)) (then (local.set $t (f64.const 0.0))))
    (if (f64.ge (local.get $t) (f64.const 1.0)) (then (local.set $t (f64.const 1.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func (export "filterAndPackSwifts")
    (param $recordCount i32)
    (param $camAbsS f64)
    (param $camU f64)
    (param $circM f64)
    (param $maxR f64)
    (param $cap i32)
    (result i32)

    (local $maxRSq f64)
    (local $candidateCount i32)
    (local $i i32)
    (local $j i32)
    (local $recPtr i32)
    (local $absS f64)
    (local $u f64)
    (local $ds f64)
    (local $du f64)
    (local $dSq f64)
    (local $visibleCount i32)
    (local $best i32)
    (local $bestD f64)
    (local $candD f64)
    (local $ti i32)
    (local $td f32)
    (local $idx i32)
    (local $outPtr i32)
    (local $dist f64)
    (local $nearFade f64)
    (local $farFade f64)
    (local $distFade f64)

    (if (i32.le_s (local.get $recordCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $recordCount) (i32.const 288))
      (then (local.set $recordCount (i32.const 288))))

    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))
    (local.set $candidateCount (i32.const 0))
    (local.set $i (i32.const 0))

    ;; 1. Filter cached records within maxR around camera.
    (block $filterDone
      (loop $filterLoop
        (br_if $filterDone (i32.ge_s (local.get $i) (local.get $recordCount)))
        (local.set $recPtr (i32.mul (local.get $i) (i32.const 96)))
        (local.set $absS (f64.load offset=0 (local.get $recPtr)))
        (local.set $u (f64.load offset=8 (local.get $recPtr)))
        (local.set $ds (call $wrap_delta_s (local.get $camAbsS) (local.get $absS) (local.get $circM)))
        (local.set $du (f64.sub (local.get $u) (local.get $camU)))
        (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
        (if (f64.le (local.get $dSq) (local.get $maxRSq))
          (then
            (i32.store
              (i32.add (i32.const 28672) (i32.shl (local.get $candidateCount) (i32.const 2)))
              (local.get $i))
            (f32.store
              (i32.add (i32.const 30720) (i32.shl (local.get $candidateCount) (i32.const 2)))
              (f32.demote_f64 (local.get $dSq)))
            (local.set $candidateCount (i32.add (local.get $candidateCount) (i32.const 1)))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $filterLoop)
      )
    )

    (if (i32.eq (local.get $candidateCount) (i32.const 0)) (then (return (i32.const 0))))

    (local.set $visibleCount
      (select (local.get $candidateCount) (local.get $cap)
        (i32.le_s (local.get $candidateCount) (local.get $cap))))

    ;; 2. Partial selection sort for top visibleCount nearest swifts.
    (if (i32.gt_s (local.get $candidateCount) (local.get $cap))
      (then
        (local.set $i (i32.const 0))
        (block $sortDone
          (loop $sortOuter
            (br_if $sortDone (i32.ge_s (local.get $i) (local.get $visibleCount)))
            (local.set $best (local.get $i))
            (local.set $bestD
              (f64.promote_f32 (f32.load (i32.add (i32.const 30720) (i32.shl (local.get $i) (i32.const 2))))))
            (local.set $j (i32.add (local.get $i) (i32.const 1)))
            (block $innerDone
              (loop $sortInner
                (br_if $innerDone (i32.ge_s (local.get $j) (local.get $candidateCount)))
                (local.set $candD
                  (f64.promote_f32 (f32.load (i32.add (i32.const 30720) (i32.shl (local.get $j) (i32.const 2))))))
                (if (f64.lt (local.get $candD) (local.get $bestD))
                  (then
                    (local.set $bestD (local.get $candD))
                    (local.set $best (local.get $j))
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $sortInner)
              )
            )
            (if (i32.ne (local.get $best) (local.get $i))
              (then
                (local.set $ti (i32.load (i32.add (i32.const 28672) (i32.shl (local.get $i) (i32.const 2)))))
                (i32.store
                  (i32.add (i32.const 28672) (i32.shl (local.get $i) (i32.const 2)))
                  (i32.load (i32.add (i32.const 28672) (i32.shl (local.get $best) (i32.const 2)))))
                (i32.store
                  (i32.add (i32.const 28672) (i32.shl (local.get $best) (i32.const 2)))
                  (local.get $ti))
                (local.set $td (f32.load (i32.add (i32.const 30720) (i32.shl (local.get $i) (i32.const 2)))))
                (f32.store
                  (i32.add (i32.const 30720) (i32.shl (local.get $i) (i32.const 2)))
                  (f32.demote_f64 (local.get $bestD)))
                (f32.store
                  (i32.add (i32.const 30720) (i32.shl (local.get $best) (i32.const 2)))
                  (local.get $td))
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $sortOuter)
          )
        )
      )
    )

    ;; 3. Pack visibleCount instances (12 f32s = 48 B each) with smooth distance fade.
    (local.set $i (i32.const 0))
    (block $packDone
      (loop $packLoop
        (br_if $packDone (i32.ge_s (local.get $i) (local.get $visibleCount)))
        (local.set $idx (i32.load (i32.add (i32.const 28672) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $recPtr (i32.mul (local.get $idx) (i32.const 96)))
        (local.set $absS (f64.load offset=0 (local.get $recPtr)))
        (local.set $u (f64.load offset=8 (local.get $recPtr)))
        (local.set $ds (call $wrap_delta_s (local.get $camAbsS) (local.get $absS) (local.get $circM)))
        (local.set $du (f64.sub (local.get $u) (local.get $camU)))
        (local.set $dist
          (f64.sqrt (f64.promote_f32 (f32.load (i32.add (i32.const 30720) (i32.shl (local.get $i) (i32.const 2)))))))
        (local.set $nearFade (call $smoothstep (f64.const 5.0) (f64.const 18.0) (local.get $dist)))
        (local.set $farFade
          (f64.sub (f64.const 1.0)
            (call $smoothstep (f64.mul (local.get $maxR) (f64.const 0.68)) (local.get $maxR) (local.get $dist))))
        (local.set $distFade (f64.mul (local.get $nearFade) (local.get $farFade)))

        (local.set $outPtr (i32.add (i32.const 32768) (i32.mul (local.get $i) (i32.const 48))))
        (f32.store offset=0 (local.get $outPtr) (f32.demote_f64 (local.get $ds)))
        (f32.store offset=4 (local.get $outPtr) (f32.demote_f64 (local.get $du)))
        (f32.store offset=8 (local.get $outPtr) (f32.demote_f64 (f64.load offset=16 (local.get $recPtr))))
        (f32.store offset=12 (local.get $outPtr) (f32.demote_f64 (f64.load offset=24 (local.get $recPtr))))
        (f32.store offset=16 (local.get $outPtr) (f32.demote_f64 (f64.load offset=32 (local.get $recPtr))))
        (f32.store offset=20 (local.get $outPtr) (f32.demote_f64 (f64.load offset=40 (local.get $recPtr))))
        (f32.store offset=24 (local.get $outPtr) (f32.demote_f64 (f64.load offset=48 (local.get $recPtr))))
        (f32.store offset=28 (local.get $outPtr) (f32.demote_f64 (f64.load offset=56 (local.get $recPtr))))
        (f32.store offset=32 (local.get $outPtr) (f32.demote_f64 (f64.load offset=64 (local.get $recPtr))))
        (f32.store offset=36 (local.get $outPtr) (f32.demote_f64 (f64.load offset=72 (local.get $recPtr))))
        (f32.store offset=40 (local.get $outPtr) (f32.demote_f64 (local.get $distFade)))
        (f32.store offset=44 (local.get $outPtr) (f32.demote_f64 (f64.load offset=80 (local.get $recPtr))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $packLoop)
      )
    )

    (local.get $visibleCount)
  )
)

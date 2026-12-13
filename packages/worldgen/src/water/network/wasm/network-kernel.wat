;; Hand-written zero-import synchronous WebAssembly kernel for
;; `packages/worldgen/src/water/network/{province,lakes}.ts` (#1502).
;;
;; Memory layout:
;;   [0..4)    i32  nearestCell out cx
;;   [4..8)    i32  nearestCell out cy
;;   [8..16)   f64  nearestCell out d2
;;   [16..)         caller-managed slices for lakes / neighbours output
(module
  (memory (export "mem") 2 256)

  (func $lane (param $h i32) (param $v i32) (result i32)
    (local.set $h (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.rotl (local.get $h) (i32.const 17)))
    (i32.mul (local.get $h) (i32.const 0x27d4eb2f))
  )

  ;; Exact xxHash32 two-lane lattice hash matching `@arcward/rng` `hash2` bit-for-bit.
  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $siteHash (param $seed i32) (param $period i32) (param $cx i32) (param $cy i32) (result i32)
    (local $wx i32)
    (local.set $wx (i32.rem_s (local.get $cx) (local.get $period)))
    (if (i32.lt_s (local.get $wx) (i32.const 0))
      (then (local.set $wx (i32.add (local.get $wx) (local.get $period))))
    )
    (call $hash2 (local.get $seed) (local.get $wx) (local.get $cy))
  )

  ;; siteX / siteY use exact binary fractions (0.25 = 2^-2, JITTER_SCALE = 0.5/1024 = 2^-11).
  (func $siteX (param $cx i32) (param $h i32) (result f64)
    (f64.add
      (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
      (f64.mul
        (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x3ff)))
        (f64.const 0.00048828125)
      )
    )
  )

  (func $siteY (param $cy i32) (param $h i32) (result f64)
    (f64.add
      (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
      (f64.mul
        (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 0x3ff)))
        (f64.const 0.00048828125)
      )
    )
  )

  ;; Stores (bx, by, bestD2) at [0], [4], [8].
  (func (export "nearestCell")
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (local $ix i32) (local $iy i32) (local $bx i32) (local $by i32)
    (local $dy i32) (local $dx i32) (local $cx i32) (local $cy i32) (local $h i32)
    (local $best f64) (local $ddx f64) (local $ddy f64) (local $d2 f64)

    (local.set $ix (i32.trunc_f64_s (f64.floor (local.get $x))))
    (local.set $iy (i32.trunc_f64_s (f64.floor (local.get $y))))
    (local.set $bx (local.get $ix))
    (local.set $by (local.get $iy))
    (local.set $best (f64.const inf))

    (local.set $dy (i32.const -1))
    (loop $rowLoop
      (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
      (local.set $dx (i32.const -1))
      (loop $colLoop
        (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
        (local.set $h (call $siteHash (local.get $seed) (local.get $period) (local.get $cx) (local.get $cy)))
        (local.set $ddx (f64.sub (local.get $x) (call $siteX (local.get $cx) (local.get $h))))
        (local.set $ddy (f64.sub (local.get $y) (call $siteY (local.get $cy) (local.get $h))))
        (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
        (if (f64.lt (local.get $d2) (local.get $best))
          (then
            (local.set $best (local.get $d2))
            (local.set $bx (local.get $cx))
            (local.set $by (local.get $cy))
          )
        )
        (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
        (br_if $colLoop (i32.le_s (local.get $dx) (i32.const 1)))
      )
      (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
      (br_if $rowLoop (i32.le_s (local.get $dy) (i32.const 1)))
    )

    (i32.store (i32.const 0) (local.get $bx))
    (i32.store (i32.const 4) (local.get $by))
    (f64.store (i32.const 8) (local.get $best))
  )

  ;; Returns 1 iff no site other than A and B is strictly nearer (x, y) than A.
  (func $onlyPairNearestImpl
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (param $ax i32) (param $ay i32) (param $bx i32) (param $by i32)
    (result i32)
    (local $ha i32) (local $r2 f64) (local $dx f64) (local $dy f64)
    (local $ix i32) (local $iy i32) (local $oy i32) (local $ox i32)
    (local $cx i32) (local $cy i32) (local $h i32)

    (local.set $ha (call $siteHash (local.get $seed) (local.get $period) (local.get $ax) (local.get $ay)))
    (local.set $dx (f64.sub (local.get $x) (call $siteX (local.get $ax) (local.get $ha))))
    (local.set $dy (f64.sub (local.get $y) (call $siteY (local.get $ay) (local.get $ha))))
    (local.set $r2 (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))

    (local.set $ix (i32.trunc_f64_s (f64.floor (local.get $x))))
    (local.set $iy (i32.trunc_f64_s (f64.floor (local.get $y))))

    (local.set $oy (i32.const -1))
    (loop $yLoop
      (local.set $cy (i32.add (local.get $iy) (local.get $oy)))
      (local.set $ox (i32.const -1))
      (loop $xLoop
        (local.set $cx (i32.add (local.get $ix) (local.get $ox)))
        (if (i32.eqz
              (i32.or
                (i32.and (i32.eq (local.get $cx) (local.get $ax)) (i32.eq (local.get $cy) (local.get $ay)))
                (i32.and (i32.eq (local.get $cx) (local.get $bx)) (i32.eq (local.get $cy) (local.get $by)))
              )
            )
          (then
            (local.set $h (call $siteHash (local.get $seed) (local.get $period) (local.get $cx) (local.get $cy)))
            (local.set $dx (f64.sub (local.get $x) (call $siteX (local.get $cx) (local.get $h))))
            (local.set $dy (f64.sub (local.get $y) (call $siteY (local.get $cy) (local.get $h))))
            (if (f64.lt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))) (local.get $r2))
              (then (return (i32.const 0)))
            )
          )
        )
        (local.set $ox (i32.add (local.get $ox) (i32.const 1)))
        (br_if $xLoop (i32.le_s (local.get $ox) (i32.const 1)))
      )
      (local.set $oy (i32.add (local.get $oy) (i32.const 1)))
      (br_if $yLoop (i32.le_s (local.get $oy) (i32.const 1)))
    )
    (i32.const 1)
  )

  (func (export "onlyPairNearest")
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (param $ax i32) (param $ay i32) (param $bx i32) (param $by i32)
    (result i32)
    (call $onlyPairNearestImpl
      (local.get $seed) (local.get $period) (local.get $x) (local.get $y)
      (local.get $ax) (local.get $ay) (local.get $bx) (local.get $by)
    )
  )

  ;; Computes sorted ascending Gabriel border neighbours of (cellS, cellU) into outPtr (i32[]).
  (func (export "neighboursOf")
    (param $seed i32) (param $period i32) (param $cellS i32) (param $cellU i32) (param $outPtr i32)
    (result i32)
    (local $id i32) (local $count i32)
    (local $dy i32) (local $dx i32) (local $cy i32) (local $wx i32) (local $nid i32)
    (local $k i32) (local $dup i32)
    (local $lo i32) (local $hi i32) (local $ax i32) (local $ay i32) (local $bx i32) (local $by i32)
    (local $d i32) (local $absDx i32) (local $absDy i32) (local $ha i32) (local $hb i32)
    (local $mx f64) (local $my f64) (local $i i32) (local $key i32) (local $j i32) (local $cur i32)

    (local.set $id (i32.add (i32.mul (local.get $cellS) (i32.const 8)) (i32.add (local.get $cellU) (i32.const 4))))
    (local.set $count (i32.const 0))

    (local.set $dy (i32.const -2))
    (loop $dyLoop
      (local.set $cy (i32.add (local.get $cellU) (local.get $dy)))
      (if (i32.and (i32.ge_s (local.get $cy) (i32.const -3)) (i32.le_s (local.get $cy) (i32.const 2)))
        (then
          (local.set $dx (i32.const -2))
          (loop $dxLoop
            (if (i32.or (i32.ne (local.get $dx) (i32.const 0)) (i32.ne (local.get $dy) (i32.const 0)))
              (then
                (local.set $wx (i32.rem_s (i32.add (local.get $cellS) (local.get $dx)) (local.get $period)))
                (if (i32.lt_s (local.get $wx) (i32.const 0))
                  (then (local.set $wx (i32.add (local.get $wx) (local.get $period))))
                )
                (local.set $nid (i32.add (i32.mul (local.get $wx) (i32.const 8)) (i32.add (local.get $cy) (i32.const 4))))
                (if (i32.ne (local.get $nid) (local.get $id))
                  (then
                    (local.set $dup (i32.const 0))
                    (local.set $k (i32.const 0))
                    (block $dupDone
                      (loop $dupLoop
                        (br_if $dupDone (i32.ge_s (local.get $k) (local.get $count)))
                        (if (i32.eq
                              (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $k) (i32.const 2))))
                              (local.get $nid)
                            )
                          (then
                            (local.set $dup (i32.const 1))
                            (br $dupDone)
                          )
                        )
                        (local.set $k (i32.add (local.get $k) (i32.const 1)))
                        (br $dupLoop)
                      )
                    )
                    (if (i32.eqz (local.get $dup))
                      (then
                        (if (i32.lt_s (local.get $id) (local.get $nid))
                          (then
                            (local.set $lo (local.get $id))
                            (local.set $hi (local.get $nid))
                          )
                          (else
                            (local.set $lo (local.get $nid))
                            (local.set $hi (local.get $id))
                          )
                        )
                        (local.set $ax (i32.shr_s (local.get $lo) (i32.const 3)))
                        (local.set $ay (i32.sub (i32.and (local.get $lo) (i32.const 7)) (i32.const 4)))
                        (local.set $bx (i32.shr_s (local.get $hi) (i32.const 3)))
                        (local.set $by (i32.sub (i32.and (local.get $hi) (i32.const 7)) (i32.const 4)))
                        (local.set $d (i32.sub (local.get $bx) (local.get $ax)))
                        (if (i32.gt_s (i32.shl (local.get $d) (i32.const 1)) (local.get $period))
                          (then (local.set $bx (i32.sub (local.get $bx) (local.get $period))))
                          (else
                            (if (i32.lt_s (i32.shl (local.get $d) (i32.const 1)) (i32.sub (i32.const 0) (local.get $period)))
                              (then (local.set $bx (i32.add (local.get $bx) (local.get $period))))
                            )
                          )
                        )
                        (local.set $absDx (i32.sub (local.get $bx) (local.get $ax)))
                        (if (i32.lt_s (local.get $absDx) (i32.const 0))
                          (then (local.set $absDx (i32.sub (i32.const 0) (local.get $absDx))))
                        )
                        (local.set $absDy (i32.sub (local.get $by) (local.get $ay)))
                        (if (i32.lt_s (local.get $absDy) (i32.const 0))
                          (then (local.set $absDy (i32.sub (i32.const 0) (local.get $absDy))))
                        )
                        (if (i32.and (i32.le_s (local.get $absDx) (i32.const 2)) (i32.le_s (local.get $absDy) (i32.const 2)))
                          (then
                            (local.set $ha (call $siteHash (local.get $seed) (local.get $period) (local.get $ax) (local.get $ay)))
                            (local.set $hb (call $siteHash (local.get $seed) (local.get $period) (local.get $bx) (local.get $by)))
                            (local.set $mx (f64.mul (f64.add (call $siteX (local.get $ax) (local.get $ha)) (call $siteX (local.get $bx) (local.get $hb))) (f64.const 0.5)))
                            (local.set $my (f64.mul (f64.add (call $siteY (local.get $ay) (local.get $ha)) (call $siteY (local.get $by) (local.get $hb))) (f64.const 0.5)))
                            (if (call $onlyPairNearestImpl (local.get $seed) (local.get $period) (local.get $mx) (local.get $my) (local.get $ax) (local.get $ay) (local.get $bx) (local.get $by))
                              (then
                                (i32.store
                                  (i32.add (local.get $outPtr) (i32.shl (local.get $count) (i32.const 2)))
                                  (local.get $nid)
                                )
                                (local.set $count (i32.add (local.get $count) (i32.const 1)))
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
            (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
            (br_if $dxLoop (i32.le_s (local.get $dx) (i32.const 2)))
          )
        )
      )
      (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
      (br_if $dyLoop (i32.le_s (local.get $dy) (i32.const 2)))
    )

    ;; Insertion sort ascending (count <= 24).
    (local.set $i (i32.const 1))
    (block $sortDone
      (loop $sortOuter
        (br_if $sortDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $key (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $shiftDone
          (loop $shiftLoop
            (br_if $shiftDone (i32.lt_s (local.get $j) (i32.const 0)))
            (local.set $cur (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $j) (i32.const 2)))))
            (br_if $shiftDone (i32.le_s (local.get $cur) (local.get $key)))
            (i32.store
              (i32.add (local.get $outPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
              (local.get $cur)
            )
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $shiftLoop)
          )
        )
        (i32.store
          (i32.add (local.get $outPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
          (local.get $key)
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sortOuter)
      )
    )
    (local.get $count)
  )

  ;; Closed-basin terminal lake solver (`lakes.ts` `terminalLakes` loop).
  ;; Resets posPtr[order[t]] = -1 cleanly on exit. Returns optimal lake cell count k >= 1.
  (func (export "solveTerminalBasin")
    (param $size i32) (param $target i32) (param $minInflowM f64)
    (param $orderPtr i32) (param $posPtr i32) (param $downPtr i32)
    (param $levelPtr i32) (param $prefMaxPtr i32) (param $badPtr i32)
    (result i32)
    (local $t i32) (local $c i32) (local $d i32) (local $pd i32)
    (local $lo i32) (local $hi i32) (local $mid i32)
    (local $l f64) (local $prevMax f64) (local $lc f64)
    (local $badAddr i32) (local $kk i32) (local $run i32) (local $k i32)

    ;; Pass 1: pos[c] = t, prefMax[t], zero bad[0..size+2)
    (local.set $t (i32.const 0))
    (block $p1Done
      (loop $p1Loop
        (br_if $p1Done (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (i32.store (i32.add (local.get $posPtr) (i32.shl (local.get $c) (i32.const 2))) (local.get $t))
        (local.set $l (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $c) (i32.const 3)))))
        (if (i32.gt_s (local.get $t) (i32.const 0))
          (then
            (if (f64.gt (local.get $prevMax) (local.get $l))
              (then (local.set $l (local.get $prevMax)))
            )
          )
        )
        (local.set $prevMax (local.get $l))
        (f64.store (i32.add (local.get $prefMaxPtr) (i32.shl (local.get $t) (i32.const 3))) (local.get $l))
        (i32.store (i32.add (local.get $badPtr) (i32.shl (local.get $t) (i32.const 2))) (i32.const 0))
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $p1Loop)
      )
    )
    (i32.store (i32.add (local.get $badPtr) (i32.shl (local.get $size) (i32.const 2))) (i32.const 0))
    (i32.store (i32.add (local.get $badPtr) (i32.shl (i32.add (local.get $size) (i32.const 1)) (i32.const 2))) (i32.const 0))

    ;; Pass 2: binary-search bad intervals [lo, t]
    (local.set $t (i32.const 1))
    (block $p2Done
      (loop $p2Loop
        (br_if $p2Done (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (local.set $d (i32.load (i32.add (local.get $downPtr) (i32.shl (local.get $c) (i32.const 2)))))
        (if (i32.ge_s (local.get $d) (i32.const 0))
          (then
            (local.set $pd (i32.load (i32.add (local.get $posPtr) (i32.shl (local.get $d) (i32.const 2)))))
            (if (i32.and (i32.ge_s (local.get $pd) (i32.const 0)) (i32.lt_s (local.get $pd) (local.get $t)))
              (then
                (local.set $lc (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $c) (i32.const 3)))))
                (local.set $lo (i32.add (local.get $pd) (i32.const 1)))
                (local.set $hi (i32.add (local.get $t) (i32.const 1)))
                (block $bsDone
                  (loop $bsLoop
                    (br_if $bsDone (i32.ge_s (local.get $lo) (local.get $hi)))
                    (local.set $mid (i32.shr_s (i32.add (local.get $lo) (local.get $hi)) (i32.const 1)))
                    (if (f64.gt
                          (f64.load (i32.add (local.get $prefMaxPtr) (i32.shl (i32.sub (local.get $mid) (i32.const 1)) (i32.const 3))))
                          (local.get $lc)
                        )
                      (then (local.set $hi (local.get $mid)))
                      (else (local.set $lo (i32.add (local.get $mid) (i32.const 1))))
                    )
                    (br $bsLoop)
                  )
                )
                (if (i32.le_s (local.get $lo) (local.get $t))
                  (then
                    (local.set $badAddr (i32.add (local.get $badPtr) (i32.shl (local.get $lo) (i32.const 2))))
                    (i32.store (local.get $badAddr) (i32.add (i32.load (local.get $badAddr)) (i32.const 1)))
                    (local.set $badAddr (i32.add (local.get $badPtr) (i32.shl (i32.add (local.get $t) (i32.const 1)) (i32.const 2))))
                    (i32.store (local.get $badAddr) (i32.sub (i32.load (local.get $badAddr)) (i32.const 1)))
                  )
                )
              )
            )
          )
        )
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $p2Loop)
      )
    )

    ;; Pass 3: sweep prefix sum up to target
    (local.set $k (i32.const 1))
    (local.set $run (i32.const 0))
    (local.set $kk (i32.const 1))
    (block $p3Done
      (loop $p3Loop
        (br_if $p3Done (i32.gt_s (local.get $kk) (local.get $target)))
        (local.set $run
          (i32.add
            (local.get $run)
            (i32.load (i32.add (local.get $badPtr) (i32.shl (local.get $kk) (i32.const 2))))
          )
        )
        (if (i32.eqz (local.get $run))
          (then
            (if (f64.le
                  (f64.load (i32.add (local.get $prefMaxPtr) (i32.shl (i32.sub (local.get $kk) (i32.const 1)) (i32.const 3))))
                  (local.get $minInflowM)
                )
              (then (local.set $k (local.get $kk)))
            )
          )
        )
        (local.set $kk (i32.add (local.get $kk) (i32.const 1)))
        (br $p3Loop)
      )
    )

    ;; Cleanup: reset pos[c] = -1
    (local.set $t (i32.const 0))
    (block $cleanDone
      (loop $cleanLoop
        (br_if $cleanDone (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (i32.store (i32.add (local.get $posPtr) (i32.shl (local.get $c) (i32.const 2))) (i32.const -1))
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $cleanLoop)
      )
    )
    (local.get $k)
  )

  ;; Zero-alloc 4-connected BFS filter (`lakes.ts` `keepFourConnected`).
  ;; Expects tagPtr[0..nx*ny) to be all 0 on entry; restores all 0 on exit.
  (func (export "filterFourConnected")
    (param $nx i32) (param $ny i32) (param $wetCount i32) (param $deepest i32)
    (param $wetPtr i32) (param $tagPtr i32) (param $queuePtr i32)
    (result i32)
    (local $k i32) (local $c i32) (local $qHead i32) (local $qLen i32)
    (local $i i32) (local $j i32) (local $nb i32) (local $w i32) (local $keep i32)

    (if (i32.le_s (local.get $wetCount) (i32.const 1))
      (then (return (local.get $wetCount)))
    )

    (local.set $k (i32.const 0))
    (block $markDone
      (loop $markLoop
        (br_if $markDone (i32.ge_s (local.get $k) (local.get $wetCount)))
        (local.set $c (i32.load (i32.add (local.get $wetPtr) (i32.shl (local.get $k) (i32.const 2)))))
        (i32.store8 (i32.add (local.get $tagPtr) (local.get $c)) (i32.const 1))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $markLoop)
      )
    )

    (i32.store8 (i32.add (local.get $tagPtr) (local.get $deepest)) (i32.const 2))
    (i32.store (local.get $queuePtr) (local.get $deepest))
    (local.set $qHead (i32.const 0))
    (local.set $qLen (i32.const 1))

    (block $bfsDone
      (loop $bfsLoop
        (br_if $bfsDone (i32.ge_s (local.get $qHead) (local.get $qLen)))
        (local.set $c (i32.load (i32.add (local.get $queuePtr) (i32.shl (local.get $qHead) (i32.const 2)))))
        (local.set $qHead (i32.add (local.get $qHead) (i32.const 1)))
        (local.set $i (i32.rem_s (local.get $c) (local.get $nx)))
        (local.set $j (i32.div_s (local.get $c) (local.get $nx)))

        (if (i32.gt_s (local.get $i) (i32.const 0))
          (then
            (local.set $nb (i32.sub (local.get $c) (i32.const 1)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
          (then
            (local.set $nb (i32.add (local.get $c) (i32.const 1)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.gt_s (local.get $j) (i32.const 0))
          (then
            (local.set $nb (i32.sub (local.get $c) (local.get $nx)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.lt_s (i32.add (local.get $j) (i32.const 1)) (local.get $ny))
          (then
            (local.set $nb (i32.add (local.get $c) (local.get $nx)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (br $bfsLoop)
      )
    )

    ;; Compact wet[] in original order and clear tagPtr cleanly.
    (local.set $w (i32.const 0))
    (local.set $k (i32.const 0))
    (block $compDone
      (loop $compLoop
        (br_if $compDone (i32.ge_s (local.get $k) (local.get $wetCount)))
        (local.set $c (i32.load (i32.add (local.get $wetPtr) (i32.shl (local.get $k) (i32.const 2)))))
        (local.set $keep (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $c))) (i32.const 2)))
        (i32.store8 (i32.add (local.get $tagPtr) (local.get $c)) (i32.const 0))
        (if (local.get $keep)
          (then
            (i32.store (i32.add (local.get $wetPtr) (i32.shl (local.get $w) (i32.const 2))) (local.get $c))
            (local.set $w (i32.add (local.get $w) (i32.const 1)))
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $compLoop)
      )
    )
    (local.get $w)
  )

  ;; Emits counter-clockwise boundary edge pairs (a, b) into edgesPtr (i32[])
  ;; in exact row-major (j, i; N, E, S, W) order matching `lakes.ts` `outline`.
  (func (export "scanLakeEdges")
    (param $nx i32) (param $ny i32) (param $lakeIdxPtr i32) (param $targetIndex i32) (param $edgesPtr i32)
    (result i32)
    (local $vw i32) (local $j i32) (local $i i32) (local $idx i32) (local $edgeCount i32)
    (local $v00 i32) (local $v10 i32) (local $v01 i32) (local $v11 i32) (local $ptr i32)

    (local.set $vw (i32.add (local.get $nx) (i32.const 1)))
    (local.set $edgeCount (i32.const 0))
    (local.set $j (i32.const 0))

    (block $yDone
      (loop $yLoop
        (br_if $yDone (i32.ge_s (local.get $j) (local.get $ny)))
        (local.set $i (i32.const 0))
        (local.set $idx (i32.mul (local.get $j) (local.get $nx)))
        (block $xDone
          (loop $xLoop
            (br_if $xDone (i32.ge_s (local.get $i) (local.get $nx)))
            (if (i32.eq
                  (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (local.get $idx) (i32.const 1))))
                  (local.get $targetIndex)
                )
              (then
                (local.set $v00 (i32.add (i32.mul (local.get $j) (local.get $vw)) (local.get $i)))
                (local.set $v10 (i32.add (local.get $v00) (i32.const 1)))
                (local.set $v01 (i32.add (local.get $v00) (local.get $vw)))
                (local.set $v11 (i32.add (local.get $v01) (i32.const 1)))

                ;; Top: (i, j - 1)
                (if (if (result i32) (i32.eq (local.get $j) (i32.const 0))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.sub (local.get $idx) (local.get $nx)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v00))
                    (i32.store offset=4 (local.get $ptr) (local.get $v10))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Right: (i + 1, j)
                (if (if (result i32) (i32.eq (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.add (local.get $idx) (i32.const 1)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v10))
                    (i32.store offset=4 (local.get $ptr) (local.get $v11))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Bottom: (i, j + 1)
                (if (if (result i32) (i32.eq (i32.add (local.get $j) (i32.const 1)) (local.get $ny))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.add (local.get $idx) (local.get $nx)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v11))
                    (i32.store offset=4 (local.get $ptr) (local.get $v01))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Left: (i - 1, j)
                (if (if (result i32) (i32.eq (local.get $i) (i32.const 0))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.sub (local.get $idx) (i32.const 1)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v01))
                    (i32.store offset=4 (local.get $ptr) (local.get $v00))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $xLoop)
          )
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $yLoop)
      )
    )
    (local.get $edgeCount)
  )
)

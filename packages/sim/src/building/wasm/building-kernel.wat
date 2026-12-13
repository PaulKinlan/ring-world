;; Hand-written zero-import WAT/WASM kernel for sim/building enclosed-shelter evaluation & deltaPosS.
;; Memory layout (1 page = 65,536 bytes, capacity = 1024 parts):
;;   0     .. 8191  : ts0[1024] f64
;;   8192  .. 16383 : s[1024] f64
;;   16384 .. 24575 : u[1024] f64
;;   24576 .. 32767 : h[1024] f64
;;   32768 .. 36863 : kindFlags[1024] i32 (-1=invalid, 0=beam, 1=wall, 2=roof, 3=strut, 4=beacon)
;;   36864 .. 37887 : outEnclosed[1024] u8 (0/1)
;;   37888 .. 37919 : outResult[8] i32 ([0]=sheltered, [1]=winningIdx, [2]=wallCount, [3]=roofCount)
(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  ;; Exact IEEE-754 truncated remainder matching JS `%` for finite inputs, m > 0.
  (func $truncRem (param $x f64) (param $m f64) (result f64)
    (f64.sub (local.get $x) (f64.mul (local.get $m) (f64.trunc (f64.div (local.get $x) (local.get $m)))))
  )

  ;; Bit-exact `@arcward/core` deltaPosS(a, b, C) across seam wraps & Great rings.
  (func $deltaPosS (export "deltaPosS")
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64)
    (result f64)
    (local $tiles f64)
    (local $halfT f64)
    (local $dt f64)
    (local $d f64)
    (local $halfC f64)
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $dt (call $truncRem (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $halfT (f64.div (local.get $tiles) (f64.const 2.0)))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $truncRem
        (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS)))
        (local.get $C)
      )
    )
    (local.set $halfC (f64.div (local.get $C) (f64.const 2.0)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $d))
    )
  )

  ;; Evaluates two-pass enclosed shelter (pass 0 = beacon kind 4, pass 1 = roof kind 2).
  ;; Writes outResult[0..3] & outEnclosed[0..count-1]. Returns 1 if sheltered, 0 otherwise.
  (func (export "evaluateShelter") (param $count i32) (param $C f64) (param $rMaxSq f64) (result i32)
    (local $pass i32)
    (local $targetKind i32)
    (local $a i32)
    (local $aOff8 i32)
    (local $aKind i32)
    (local $i i32)
    (local $iOff8 i32)
    (local $pKind i32)
    (local $winIdx i32)
    (local $bestWalls i32)
    (local $bestRoofs i32)
    (local $wallCount i32)
    (local $roofCount i32)
    (local $quadMask i32)
    (local $aTs0 f64)
    (local $aS f64)
    (local $aU f64)
    (local $aH f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)

    (i32.store (i32.const 37888) (i32.const 0))
    (i32.store (i32.const 37892) (i32.const -1))
    (i32.store (i32.const 37896) (i32.const 0))
    (i32.store (i32.const 37900) (i32.const 0))

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0))
          (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0.0))))
      (then (return (i32.const 0)))
    )
    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))

    (local.set $winIdx (i32.const -1))
    (local.set $bestWalls (i32.const 0))
    (local.set $bestRoofs (i32.const 0))
    (local.set $pass (i32.const 0))

    (block $doneSearch
      (loop $passLoop
        (local.set $targetKind (select (i32.const 4) (i32.const 2) (i32.eq (local.get $pass) (i32.const 0))))
        (local.set $a (i32.const 0))
        (loop $aLoop
          (local.set $aKind (i32.load (i32.add (i32.const 32768) (i32.shl (local.get $a) (i32.const 2)))))
          (if (i32.eq (local.get $aKind) (local.get $targetKind))
            (then
              (local.set $aOff8 (i32.shl (local.get $a) (i32.const 3)))
              (local.set $aTs0 (f64.load (local.get $aOff8)))
              (local.set $aS (f64.load (i32.add (i32.const 8192) (local.get $aOff8))))
              (local.set $aU (f64.load (i32.add (i32.const 16384) (local.get $aOff8))))
              (local.set $aH (f64.load (i32.add (i32.const 24576) (local.get $aOff8))))
              (local.set $wallCount (i32.const 0))
              (local.set $roofCount (i32.const 0))
              (local.set $quadMask (i32.const 0))

              (local.set $i (i32.const 0))
              (loop $iLoop
                (local.set $pKind (i32.load (i32.add (i32.const 32768) (i32.shl (local.get $i) (i32.const 2)))))
                (if (i32.and (i32.ge_s (local.get $pKind) (i32.const 0)) (i32.le_s (local.get $pKind) (i32.const 4)))
                  (then
                    (local.set $iOff8 (i32.shl (local.get $i) (i32.const 3)))
                    (local.set $ds
                      (call $deltaPosS
                        (local.get $aTs0) (local.get $aS)
                        (f64.load (local.get $iOff8))
                        (f64.load (i32.add (i32.const 8192) (local.get $iOff8)))
                        (local.get $C)
                      )
                    )
                    (local.set $du (f64.sub (f64.load (i32.add (i32.const 16384) (local.get $iOff8))) (local.get $aU)))
                    (local.set $dh (f64.sub (f64.load (i32.add (i32.const 24576) (local.get $iOff8))) (local.get $aH)))
                    (if (i32.and
                          (i32.and (call $isFinite (local.get $ds))
                            (i32.and (call $isFinite (local.get $du)) (call $isFinite (local.get $dh))))
                          (i32.and
                            (f64.le (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $rMaxSq))
                            (f64.le (f64.abs (local.get $dh)) (f64.const 6.5))
                          )
                        )
                      (then
                        (if (i32.eq (local.get $pKind) (i32.const 2))
                          (then (local.set $roofCount (i32.add (local.get $roofCount) (i32.const 1))))
                          (else
                            (if (i32.ne (local.get $pKind) (i32.const 4))
                              (then
                                (local.set $wallCount (i32.add (local.get $wallCount) (i32.const 1)))
                                (if (f64.ge (f64.abs (local.get $ds)) (f64.abs (local.get $du)))
                                  (then
                                    (local.set $quadMask
                                      (i32.or (local.get $quadMask) (select (i32.const 1) (i32.const 2) (f64.ge (local.get $ds) (f64.const 0.0))))
                                    )
                                  )
                                  (else
                                    (local.set $quadMask
                                      (i32.or (local.get $quadMask) (select (i32.const 4) (i32.const 8) (f64.ge (local.get $du) (f64.const 0.0))))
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
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br_if $iLoop (i32.lt_s (local.get $i) (local.get $count)))
              )

              (if (i32.and (i32.ge_s (local.get $wallCount) (i32.const 3))
                    (i32.and (i32.ge_s (i32.popcnt (local.get $quadMask)) (i32.const 3))
                      (i32.ge_s (local.get $roofCount) (i32.const 1))))
                (then
                  (local.set $winIdx (local.get $a))
                  (i32.store (i32.const 37888) (i32.const 1))
                  (i32.store (i32.const 37892) (local.get $a))
                  (i32.store (i32.const 37896) (local.get $wallCount))
                  (i32.store (i32.const 37900) (local.get $roofCount))
                  (br $doneSearch)
                )
              )
              (if (i32.gt_s (i32.add (local.get $wallCount) (local.get $roofCount))
                    (i32.add (local.get $bestWalls) (local.get $bestRoofs)))
                (then
                  (local.set $bestWalls (local.get $wallCount))
                  (local.set $bestRoofs (local.get $roofCount))
                )
              )
            )
          )
          (local.set $a (i32.add (local.get $a) (i32.const 1)))
          (br_if $aLoop (i32.lt_s (local.get $a) (local.get $count)))
        )
        (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
        (br_if $passLoop (i32.lt_s (local.get $pass) (i32.const 2)))
      )
    )

    (if (i32.lt_s (local.get $winIdx) (i32.const 0))
      (then
        (i32.store (i32.const 37896) (local.get $bestWalls))
        (i32.store (i32.const 37900) (local.get $bestRoofs))
        (return (i32.const 0))
      )
    )

    ;; Mark enclosed parts around winningAnchor index.
    (local.set $aOff8 (i32.shl (local.get $winIdx) (i32.const 3)))
    (local.set $aTs0 (f64.load (local.get $aOff8)))
    (local.set $aS (f64.load (i32.add (i32.const 8192) (local.get $aOff8))))
    (local.set $aU (f64.load (i32.add (i32.const 16384) (local.get $aOff8))))
    (local.set $aH (f64.load (i32.add (i32.const 24576) (local.get $aOff8))))
    (local.set $i (i32.const 0))
    (loop $mLoop
      (local.set $pKind (i32.load (i32.add (i32.const 32768) (i32.shl (local.get $i) (i32.const 2)))))
      (if (i32.ge_s (local.get $pKind) (i32.const 0))
        (then
          (local.set $iOff8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ds
            (call $deltaPosS
              (local.get $aTs0) (local.get $aS)
              (f64.load (local.get $iOff8))
              (f64.load (i32.add (i32.const 8192) (local.get $iOff8)))
              (local.get $C)
            )
          )
          (local.set $du (f64.sub (f64.load (i32.add (i32.const 16384) (local.get $iOff8))) (local.get $aU)))
          (local.set $dh (f64.sub (f64.load (i32.add (i32.const 24576) (local.get $iOff8))) (local.get $aH)))
          (i32.store8
            (i32.add (i32.const 36864) (local.get $i))
            (i32.and
              (i32.and (call $isFinite (local.get $ds))
                (i32.and (call $isFinite (local.get $du)) (call $isFinite (local.get $dh))))
              (i32.and
                (f64.le (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $rMaxSq))
                (f64.le (f64.abs (local.get $dh)) (f64.const 6.5))
              )
            )
          )
        )
        (else
          (i32.store8 (i32.add (i32.const 36864) (local.get $i)) (i32.const 0))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $mLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
    (i32.const 1)
  )
)

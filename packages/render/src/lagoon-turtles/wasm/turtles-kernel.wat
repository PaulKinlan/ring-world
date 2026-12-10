;; Zero-import WebAssembly placement kernel for packages/render/src/lagoon-turtles.
;; Static 1-page memory (65,536 B, zero memory.grow, zero imports, <= 4,096 B compiled binary).
;;
;; Static dense layout:
;;   0..2047      f64[256] candCenterS
;;   2048..4095   f64[256] candCenterU
;;   4096..6143   i64[256] candHCell
;;   6144..7167   i32[256] candChildCount
;;   7168..8191   i32[256] accCandIndex
;;   8192..10239  f64[256] accCenterH
;;   10240..11263 f64[128] recAbsS
;;   11264..12287 f64[128] recU
;;   12288..13311 f64[128] recSubH
;;   13312..14335 f64[128] recShellLen
;;   14336..15359 f64[128] recHeading
;;   15360..16383 f64[128] recSwimSpan
;;   16384..17407 f64[128] recStrokeFreq
;;   17408..18431 f64[128] recPhase
;;   18432..19455 f64[128] recVariant
;;   19456..20479 f64[128] recSpeedRadS
;;   20480..21503 f64[128] recDepthVis
;;   21504..22015 i32[128] sortIdx
;;   22016..22527 f32[128] sortDistSq
;;   22528..23551 f64[128] recDs
;;   23552..24575 f64[128] recDu
;;   24576..27647 f32[768] outPacked (64 * 12 floats)

(module
  (memory (export "memory") 1 1)

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  ;; Matching lagoon-turtles `hashToUnit`: Number(h & 0x1fffffffn) / 0x20000000
  (func $hash_to_unit (param $h i64) (result f64)
    (f64.div
      (f64.convert_i64_u (i64.and (local.get $h) (i64.const 0x1fffffff)))
      (f64.const 536870912.0)
    )
  )

  ;; Exact IEEE-754 x % y for finite y > 0 using Veltkamp 27-bit split
  (func $fmod_pos (param $x f64) (param $y f64) (result f64)
    (local $ax f64) (local $r f64) (local $q f64) (local $t f64)
    (local $qh f64) (local $ql f64) (local $yh f64) (local $yl f64)
    (local $phi f64) (local $plo f64) (local $iter i32)

    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const nan)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.lt (local.get $ax) (f64.add (local.get $y) (local.get $y)))
      (then
        (if (result f64) (f64.ge (local.get $x) (f64.const 0.0))
          (then (f64.sub (local.get $x) (local.get $y)))
          (else (f64.add (local.get $x) (local.get $y)))
        )
        (return)
      )
    )

    (local.set $r (local.get $x))
    (local.set $t (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $yh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $y))))
    (local.set $yl (f64.sub (local.get $y) (local.get $yh)))

    (block $done
      (loop $reduce
        (br_if $done (f64.lt (f64.abs (local.get $r)) (local.get $y)))
        (br_if $done (i32.ge_u (local.get $iter) (i32.const 8)))
        (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
        (local.set $q (f64.trunc (f64.div (local.get $r) (local.get $y))))
        (br_if $done (f64.eq (local.get $q) (f64.const 0.0)))
        (local.set $t (f64.mul (local.get $q) (f64.const 134217729.0)))
        (local.set $qh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $q))))
        (local.set $ql (f64.sub (local.get $q) (local.get $qh)))
        (local.set $phi (f64.mul (local.get $q) (local.get $y)))
        (local.set $plo
          (f64.add
            (f64.add
              (f64.add (f64.sub (f64.mul (local.get $qh) (local.get $yh)) (local.get $phi)) (f64.mul (local.get $qh) (local.get $yl)))
              (f64.mul (local.get $ql) (local.get $yh))
            )
            (f64.mul (local.get $ql) (local.get $yl))
          )
        )
        (local.set $r (f64.sub (f64.sub (local.get $r) (local.get $phi)) (local.get $plo)))
        (br $reduce)
      )
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $y))))))
      (else (if (f64.gt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.sub (local.get $r) (local.get $y))))))
    )
    (local.get $r)
  )

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod_pos (local.get $a) (local.get $n)))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  (func $floor_mod_1 (param $x f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (f64.sub (local.get $x) (f64.trunc (local.get $x))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (f64.const 1.0)))
        (if (f64.ge (local.get $w) (f64.const 1.0)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  ;; Exact lagoon-turtles wrapDeltaS(refS, targetS, C) = d = (targetS - refS) % C; [-C/2, +C/2)
  (func $wrap_delta_s (param $refS f64) (param $targetS f64) (param $C f64) (param $halfC f64) (result f64)
    (local $d f64)
    (local.set $d (call $fmod_pos (f64.sub (local.get $targetS) (local.get $refS)) (local.get $C)))
    (if (f64.ge (local.get $d) (local.get $halfC)) (then (local.set $d (f64.sub (local.get $d) (local.get $C)))))
    (if (f64.lt (local.get $d) (f64.neg (local.get $halfC))) (then (local.set $d (f64.add (local.get $d) (local.get $C)))))
    (local.get $d)
  )

  (func $is_strip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_1 (local.get $sNorm)))
    (local.set $p (call $floor_mod_1 (f64.mul (local.get $f) (local.get $pairsF))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  ;; Exact lagoon-turtles `isLagoonTurtlesInOneillWindow(ring, absS, marginM)`:
  ;; margin = 0.015 + (marginM > 0 ? min(0.25, marginM / C) : 0)
  (func $is_in_window (param $pairs i32) (param $C f64) (param $absS f64) (param $marginM f64) (result i32)
    (local $pairsF f64) (local $sNorm f64) (local $extraFrac f64) (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absS) (local.get $C)) (local.get $C)))
    (if (call $is_strip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (local.set $extraFrac
      (if (result f64) (f64.gt (local.get $marginM) (f64.const 0.0))
        (then (f64.min (f64.const 0.25) (f64.div (local.get $marginM) (local.get $C))))
        (else (f64.const 0.0))
      )
    )
    (local.set $margin (f64.add (f64.const 0.015) (local.get $extraFrac)))
    (if (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.sub (local.get $sNorm) (local.get $margin))))
      (then (return (i32.const 1)))
    )
    (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.add (local.get $sNorm) (local.get $margin))))
  )

  ;; Phase A: concentric square shell scan & hash filtering (0 BigInt allocations).
  (func (export "prep_cells")
    (param $camCellS f64) (param $camCellU f64) (param $cellsAround f64) (param $actualCellS f64)
    (param $C f64) (param $uLimit f64) (param $spawnChance f64) (param $isReefRich i32)
    (param $windowPairs i32) (param $seedLo i32) (param $seedHi i32)
    (result i32)
    (local $seed64 i64) (local $seedBig i64) (local $cellHalfMargin f64)
    (local $ringDist i32) (local $duCell i32) (local $dsCell i32) (local $absDs i32) (local $absDu i32)
    (local $cellS f64) (local $cellU f64) (local $cellCenterS f64) (local $cellCenterU f64)
    (local $cellHash i64) (local $countHash i64) (local $countInCell i32) (local $k i32) (local $validChildren i32)
    (local $h0 i64) (local $h1 i64) (local $absS f64) (local $u f64) (local $shellLenM f64) (local $swimSpanM f64)
    (local $candCount i32) (local $off8 i32)

    (local.set $seed64
      (i64.or
        (i64.extend_i32_u (local.get $seedLo))
        (i64.shl (i64.extend_i32_u (local.get $seedHi)) (i64.const 32))
      )
    )
    (local.set $seedBig (i64.mul (local.get $seed64) (i64.const 0x517cc1b727220a95)))
    (local.set $cellHalfMargin (f64.mul (local.get $actualCellS) (f64.const 0.5)))

    (local.set $ringDist (i32.const 0))
    (loop $ring_loop
      (if (i32.le_s (local.get $ringDist) (i32.const 7))
        (then
          (local.set $duCell (i32.sub (i32.const 0) (local.get $ringDist)))
          (loop $du_loop
            (if (i32.le_s (local.get $duCell) (local.get $ringDist))
              (then
                (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringDist)))
                (loop $ds_loop
                  (if (i32.le_s (local.get $dsCell) (local.get $ringDist))
                    (then
                      (block $next_cell
                        (local.set $absDs (if (result i32) (i32.lt_s (local.get $dsCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $dsCell))) (else (local.get $dsCell))))
                        (local.set $absDu (if (result i32) (i32.lt_s (local.get $duCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $duCell))) (else (local.get $duCell))))
                        (br_if $next_cell (i32.ne (if (result i32) (i32.gt_s (local.get $absDs) (local.get $absDu)) (then (local.get $absDs)) (else (local.get $absDu))) (local.get $ringDist)))

                        (local.set $cellS (call $floor_mod (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dsCell))) (local.get $cellsAround)))
                        (local.set $cellU (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $duCell))))
                        (local.set $cellCenterS (f64.mul (f64.add (local.get $cellS) (f64.const 0.5)) (local.get $actualCellS)))
                        (local.set $cellCenterU (f64.mul (f64.add (local.get $cellU) (f64.const 0.5)) (f64.const 36.0)))
                        (br_if $next_cell (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $uLimit)))
                        (br_if $next_cell (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $cellCenterS) (local.get $cellHalfMargin)))

                        (local.set $cellHash
                          (call $mix64
                            (i64.xor
                              (i64.xor
                                (local.get $seedBig)
                                (i64.mul (i64.trunc_f64_s (local.get $cellS)) (i64.const 0x9e3779b185ebca87))
                              )
                              (i64.mul (i64.trunc_f64_s (local.get $cellU)) (i64.const 0xc2b2ae3d27d4eb4f))
                            )
                          )
                        )
                        (br_if $next_cell (f64.gt (call $hash_to_unit (local.get $cellHash)) (local.get $spawnChance)))

                        ;; Exact child count in this cell passing uLimit & Option B glass checks
                        (local.set $countHash (call $mix64 (i64.xor (local.get $cellHash) (i64.const 0x243f6a8885a308d3))))
                        (local.set $countInCell
                          (if (result i32) (i32.and (local.get $isReefRich) (f64.lt (call $hash_to_unit (local.get $countHash)) (f64.const 0.42)))
                            (then (i32.const 2))
                            (else (i32.const 1))
                          )
                        )
                        (local.set $validChildren (i32.const 0))
                        (local.set $k (i32.const 0))
                        (loop $child_count_loop
                          (if (i32.lt_s (local.get $k) (local.get $countInCell))
                            (then
                              (block $next_k
                                (local.set $h0
                                  (call $mix64
                                    (i64.xor
                                      (local.get $cellHash)
                                      (i64.mul (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1))) (i64.const 0x13198a2e03707344))
                                    )
                                  )
                                )
                                (local.set $h1 (call $mix64 (i64.xor (local.get $h0) (i64.const 0xa4093822299f31d0))))
                                (local.set $absS
                                  (call $floor_mod
                                    (f64.add (local.get $cellCenterS) (f64.mul (f64.mul (f64.sub (call $hash_to_unit (local.get $h0)) (f64.const 0.5)) (local.get $actualCellS)) (f64.const 0.72)))
                                    (local.get $C)
                                  )
                                )
                                (local.set $u
                                  (f64.add (local.get $cellCenterU) (f64.mul (f64.sub (call $hash_to_unit (i64.shr_u (local.get $h0) (i64.const 17))) (f64.const 0.5)) (f64.const 25.92)))
                                )
                                (br_if $next_k (f64.gt (f64.abs (local.get $u)) (local.get $uLimit)))
                                (local.set $shellLenM (f64.add (f64.const 1.15) (f64.mul (call $hash_to_unit (local.get $h1)) (f64.const 0.8))))
                                (local.set $swimSpanM (f64.add (f64.const 5.0) (f64.mul (call $hash_to_unit (i64.shr_u (local.get $h1) (i64.const 17))) (f64.const 6.0))))
                                (br_if $next_k (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $absS) (f64.add (local.get $swimSpanM) (local.get $shellLenM))))
                                (local.set $validChildren (i32.add (local.get $validChildren) (i32.const 1)))
                              )
                              (local.set $k (i32.add (local.get $k) (i32.const 1)))
                              (br $child_count_loop)
                            )
                          )
                        )

                        (if (i32.lt_s (local.get $candCount) (i32.const 256))
                          (then
                            (local.set $off8 (i32.shl (local.get $candCount) (i32.const 3)))
                            (f64.store offset=0 (local.get $off8) (local.get $cellCenterS))
                            (f64.store offset=2048 (local.get $off8) (local.get $cellCenterU))
                            (i64.store offset=4096 (local.get $off8) (local.get $cellHash))
                            (i32.store offset=6144 (i32.shl (local.get $candCount) (i32.const 2)) (local.get $validChildren))
                            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                          )
                        )
                      )
                      (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                      (br $ds_loop)
                    )
                  )
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $du_loop)
              )
            )
          )
          (local.set $ringDist (i32.add (local.get $ringDist) (i32.const 1)))
          (br $ring_loop)
        )
      )
    )
    (local.get $candCount)
  )

  ;; Phase B: expand accepted shallow-reef cells into SoA cache rec*[0..recCount-1]
  (func (export "expand_cells")
    (param $accCount i32) (param $actualCellS f64) (param $C f64) (param $uLimit f64) (param $isReefRich i32) (param $windowPairs i32)
    (result i32)
    (local $a i32) (local $candIdx i32) (local $candOff8 i32)
    (local $cellCenterS f64) (local $cellCenterU f64) (local $cellHash i64) (local $centerH f64)
    (local $countHash i64) (local $countInCell i32) (local $k i32) (local $recCount i32) (local $recOff8 i32)
    (local $h0 i64) (local $h1 i64) (local $h2 i64) (local $h3 i64)
    (local $absS f64) (local $u f64) (local $shellLenM f64) (local $swimSpanM f64)
    (local $maxSafeDepth f64) (local $depthM f64) (local $strokeRange f64) (local $uJitterSpan f64)

    (local.set $strokeRange (f64.sub (f64.const 0.44) (f64.const 0.24)))
    (local.set $uJitterSpan (f64.mul (f64.const 36.0) (f64.const 0.72)))

    (loop $acc_loop
      (if (i32.and (i32.lt_s (local.get $a) (local.get $accCount)) (i32.lt_s (local.get $recCount) (i32.const 128)))
        (then
          (local.set $candIdx (i32.load offset=7168 (i32.shl (local.get $a) (i32.const 2))))
          (local.set $candOff8 (i32.shl (local.get $candIdx) (i32.const 3)))
          (local.set $cellCenterS (f64.load offset=0 (local.get $candOff8)))
          (local.set $cellCenterU (f64.load offset=2048 (local.get $candOff8)))
          (local.set $cellHash (i64.load offset=4096 (local.get $candOff8)))
          (local.set $centerH (f64.load offset=8192 (i32.shl (local.get $a) (i32.const 3))))

          (local.set $countHash (call $mix64 (i64.xor (local.get $cellHash) (i64.const 0x243f6a8885a308d3))))
          (local.set $countInCell
            (if (result i32) (i32.and (local.get $isReefRich) (f64.lt (call $hash_to_unit (local.get $countHash)) (f64.const 0.42)))
              (then (i32.const 2))
              (else (i32.const 1))
            )
          )
          (local.set $maxSafeDepth
            (f64.min (f64.const 4.0) (f64.max (f64.const 0.5) (f64.sub (f64.neg (local.get $centerH)) (f64.const 0.35))))
          )

          (local.set $k (i32.const 0))
          (loop $k_loop
            (if (i32.and (i32.lt_s (local.get $k) (local.get $countInCell)) (i32.lt_s (local.get $recCount) (i32.const 128)))
              (then
                (block $next_k
                  (local.set $h0
                    (call $mix64
                      (i64.xor
                        (local.get $cellHash)
                        (i64.mul (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1))) (i64.const 0x13198a2e03707344))
                      )
                    )
                  )
                  (local.set $h1 (call $mix64 (i64.xor (local.get $h0) (i64.const 0xa4093822299f31d0))))
                  (local.set $h2 (call $mix64 (i64.xor (local.get $h1) (i64.const 0x082efa98ec4e6c89))))
                  (local.set $h3 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x452821e638d01377))))

                  (local.set $absS
                    (call $floor_mod
                      (f64.add (local.get $cellCenterS) (f64.mul (f64.mul (f64.sub (call $hash_to_unit (local.get $h0)) (f64.const 0.5)) (local.get $actualCellS)) (f64.const 0.72)))
                      (local.get $C)
                    )
                  )
                  (local.set $u
                    (f64.add (local.get $cellCenterU) (f64.mul (f64.sub (call $hash_to_unit (i64.shr_u (local.get $h0) (i64.const 17))) (f64.const 0.5)) (local.get $uJitterSpan)))
                  )
                  (br_if $next_k (f64.gt (f64.abs (local.get $u)) (local.get $uLimit)))
                  (local.set $shellLenM (f64.add (f64.const 1.15) (f64.mul (call $hash_to_unit (local.get $h1)) (f64.const 0.8))))
                  (local.set $swimSpanM (f64.add (f64.const 5.0) (f64.mul (call $hash_to_unit (i64.shr_u (local.get $h1) (i64.const 17))) (f64.const 6.0))))
                  (br_if $next_k (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $absS) (f64.add (local.get $swimSpanM) (local.get $shellLenM))))

                  (local.set $depthM
                    (f64.add
                      (f64.const 0.5)
                      (f64.mul (call $hash_to_unit (local.get $h2)) (f64.max (f64.const 0.0) (f64.sub (local.get $maxSafeDepth) (f64.const 0.5))))
                    )
                  )

                  (local.set $recOff8 (i32.shl (local.get $recCount) (i32.const 3)))
                  (f64.store offset=10240 (local.get $recOff8) (local.get $absS))
                  (f64.store offset=11264 (local.get $recOff8) (local.get $u))
                  (f64.store offset=12288 (local.get $recOff8) (f64.neg (local.get $depthM)))
                  (f64.store offset=13312 (local.get $recOff8) (local.get $shellLenM))
                  (f64.store offset=14336 (local.get $recOff8) (f64.mul (call $hash_to_unit (i64.shr_u (local.get $h2) (i64.const 17))) (f64.const 6.283185307179586)))
                  (f64.store offset=15360 (local.get $recOff8) (local.get $swimSpanM))
                  (f64.store offset=16384 (local.get $recOff8) (f64.add (f64.const 0.24) (f64.mul (call $hash_to_unit (local.get $h3)) (local.get $strokeRange))))
                  (f64.store offset=17408 (local.get $recOff8) (call $hash_to_unit (i64.shr_u (local.get $h3) (i64.const 17))))
                  (f64.store offset=18432 (local.get $recOff8) (call $hash_to_unit (call $mix64 (i64.xor (local.get $h3) (i64.const 0xbe5466cf34e90c6c)))))
                  (f64.store offset=19456 (local.get $recOff8) (f64.add (f64.const 0.14) (f64.mul (call $hash_to_unit (call $mix64 (i64.xor (local.get $h2) (i64.const 0xc0ac29b7c97c50dd)))) (f64.const 0.14))))
                  (f64.store offset=20480 (local.get $recOff8) (f64.max (f64.const 0.65) (f64.sub (f64.const 1.0) (f64.mul (f64.sub (local.get $depthM) (f64.const 0.5)) (f64.const 0.09)))))

                  (local.set $recCount (i32.add (local.get $recCount) (i32.const 1)))
                )
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $k_loop)
              )
            )
          )
          (local.set $a (i32.add (local.get $a) (i32.const 1)))
          (br $acc_loop)
        )
      )
    )
    (local.get $recCount)
  )

  ;; Phase C (warm 60 Hz): wrap filter, insertion sort closest-first if candCount > cap, & f32 packing.
  (func (export "pack_instances")
    (param $recCount i32) (param $camAbsS f64) (param $camU f64) (param $C f64) (param $maxR f64) (param $cap i32)
    (result i32)
    (local $n i32) (local $i i32) (local $j i32) (local $off8 i32) (local $off4 i32)
    (local $halfC f64) (local $maxRSq f64) (local $ds f64) (local $du f64) (local $dSq f64)
    (local $candCount i32) (local $visibleCount i32)
    (local $idx i32) (local $d f32) (local $idxOff8 i32) (local $base i32)

    (if (i32.le_s (local.get $recCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 128) (local.get $recCount) (i32.gt_s (local.get $recCount) (i32.const 128))))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))

    (loop $filter_loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ds (call $wrap_delta_s (local.get $camAbsS) (f64.load offset=10240 (local.get $off8)) (local.get $C) (local.get $halfC)))
          (local.set $du (f64.sub (f64.load offset=11264 (local.get $off8)) (local.get $camU)))
          (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (if (f64.le (local.get $dSq) (local.get $maxRSq))
            (then
              (f64.store offset=22528 (local.get $off8) (local.get $ds))
              (f64.store offset=23552 (local.get $off8) (local.get $du))
              (local.set $off4 (i32.shl (local.get $candCount) (i32.const 2)))
              (i32.store offset=21504 (local.get $off4) (local.get $i))
              (f32.store offset=22016 (local.get $off4) (f32.demote_f64 (local.get $dSq)))
              (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $filter_loop)
        )
      )
    )

    (if (i32.le_s (local.get $candCount) (i32.const 0)) (then (return (i32.const 0))))

    ;; Insertion sort closest-first when candidates exceed quality cap (matching TS placement.ts exactly)
    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $i (i32.const 1))
        (loop $sort_outer
          (if (i32.lt_s (local.get $i) (local.get $candCount))
            (then
              (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
              (local.set $idx (i32.load offset=21504 (local.get $off4)))
              (local.set $d (f32.load offset=22016 (local.get $off4)))
              (local.set $j (i32.sub (local.get $i) (i32.const 1)))
              (block $sort_done
                (loop $sort_inner
                  (br_if $sort_done (i32.lt_s (local.get $j) (i32.const 0)))
                  (local.set $off4 (i32.shl (local.get $j) (i32.const 2)))
                  (br_if $sort_done (f32.le (f32.load offset=22016 (local.get $off4)) (local.get $d)))
                  (i32.store offset=21504 (i32.add (local.get $off4) (i32.const 4)) (i32.load offset=21504 (local.get $off4)))
                  (f32.store offset=22016 (i32.add (local.get $off4) (i32.const 4)) (f32.load offset=22016 (local.get $off4)))
                  (local.set $j (i32.sub (local.get $j) (i32.const 1)))
                  (br $sort_inner)
                )
              )
              (local.set $off4 (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
              (i32.store offset=21504 (local.get $off4) (local.get $idx))
              (f32.store offset=22016 (local.get $off4) (local.get $d))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $sort_outer)
            )
          )
        )
      )
    )

    (local.set $visibleCount (select (local.get $candCount) (local.get $cap) (i32.lt_s (local.get $candCount) (local.get $cap))))
    (local.set $i (i32.const 0))
    (loop $pack_loop
      (if (i32.lt_s (local.get $i) (local.get $visibleCount))
        (then
          (local.set $idx (i32.load offset=21504 (i32.shl (local.get $i) (i32.const 2))))
          (local.set $idxOff8 (i32.shl (local.get $idx) (i32.const 3)))
          (local.set $base (i32.mul (local.get $i) (i32.const 48)))
          (f32.store offset=24576 (local.get $base) (f32.demote_f64 (f64.load offset=22528 (local.get $idxOff8))))
          (f32.store offset=24580 (local.get $base) (f32.demote_f64 (f64.load offset=23552 (local.get $idxOff8))))
          (f32.store offset=24584 (local.get $base) (f32.demote_f64 (f64.load offset=12288 (local.get $idxOff8))))
          (f32.store offset=24588 (local.get $base) (f32.demote_f64 (f64.load offset=13312 (local.get $idxOff8))))
          (f32.store offset=24592 (local.get $base) (f32.demote_f64 (f64.load offset=14336 (local.get $idxOff8))))
          (f32.store offset=24596 (local.get $base) (f32.demote_f64 (f64.load offset=15360 (local.get $idxOff8))))
          (f32.store offset=24600 (local.get $base) (f32.demote_f64 (f64.load offset=16384 (local.get $idxOff8))))
          (f32.store offset=24604 (local.get $base) (f32.demote_f64 (f64.load offset=17408 (local.get $idxOff8))))
          (f32.store offset=24608 (local.get $base) (f32.demote_f64 (f64.load offset=18432 (local.get $idxOff8))))
          (f32.store offset=24612 (local.get $base) (f32.demote_f64 (f64.load offset=19456 (local.get $idxOff8))))
          (f32.store offset=24616 (local.get $base) (f32.demote_f64 (f64.load offset=20480 (local.get $idxOff8))))
          (f32.store offset=24620 (local.get $base) (f32.const 0.0))

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $pack_loop)
        )
      )
    )
    (local.get $visibleCount)
  )
)

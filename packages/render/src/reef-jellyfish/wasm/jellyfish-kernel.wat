;; Zero-import WebAssembly placement kernel for packages/render/src/reef-jellyfish.
;; Static 1-page memory (65,536 B, zero memory.grow, zero imports, <= 4,096 B compiled binary).
;;
;; Static dense layout:
;;   0..2047      f64[256] candBloomS
;;   2048..4095   f64[256] candBloomU
;;   4096..6143   i64[256] candHCell
;;   6144..7167   i32[256] candChildCount
;;   7168..8191   i32[256] accCandIndex
;;   8192..10239  f64[256] accHC
;;   10240..11775 f64[192] recAbsS
;;   11776..13311 f64[192] recU
;;   13312..14847 f64[192] recSubH
;;   14848..16383 f64[192] recDriftSpan
;;   16384..17919 f64[192] recBellSize
;;   17920..19455 f64[192] recPhase
;;   19456..20991 f64[192] recPulseFreq
;;   20992..22527 f64[192] recDriftAngle
;;   22528..24063 f64[192] recVariant
;;   24064..24831 i32[192] sortIdx
;;   24832..25599 f32[192] sortDistSq
;;   25600..27135 f64[192] recDs
;;   27136..28671 f64[192] recDu
;;   28672..33279 f32[1152] outPacked (96 * 12 floats)

(module
  (memory (export "memory") 1 1)

  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $u01 (param $h i64) (result f64)
    (f64.div
      (f64.convert_i64_u (i64.shr_u (local.get $h) (i64.const 11)))
      (f64.const 9007199254740992.0)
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

  ;; Bit-exact @arcward/core floorMod(a, n) for finite n > 0
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod_pos (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $w))
      )
    )
    (local.get $r)
  )

  ;; Exact floorMod(x, 1.0)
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

  ;; wrapDeltaS(fromS, toS, C) = r > 0.5*C ? r - C : r
  (func $wrap_delta_s (param $fromS f64) (param $toS f64) (param $C f64) (param $halfC f64) (result f64)
    (local $d f64)
    (local.set $d (call $floor_mod (f64.sub (local.get $toS) (local.get $fromS)) (local.get $C)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (return (f64.sub (local.get $d) (local.get $C))))
    )
    (local.get $d)
  )

  ;; Exact Option B window strip check for positive finite C and pairs > 0
  (func $is_strip (param $pairsF f64) (param $sNorm f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_1 (local.get $sNorm)))
    (local.set $p (call $floor_mod_1 (f64.mul (local.get $f) (local.get $pairsF))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $is_in_window (param $pairs i32) (param $C f64) (param $absSM f64) (result i32)
    (local $pairsF f64) (local $sNorm f64) (local $margin f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absSM) (local.get $C)) (local.get $C)))
    (if (call $is_strip (local.get $pairsF) (local.get $sNorm)) (then (return (i32.const 1))))
    (local.set $margin (f64.div (f64.const 0.015) (local.get $pairsF)))
    (if (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.sub (local.get $sNorm) (local.get $margin))))
      (then (return (i32.const 1)))
    )
    (call $is_strip (local.get $pairsF) (call $floor_mod_1 (f64.add (local.get $sNorm) (local.get $margin))))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.min
        (f64.const 1.0)
        (f64.max (f64.const 0.0) (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0))))
      )
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Phase A: concentric disc cell scan & hash filtering (zero BigInt allocations).
  ;; Populates candBloomS[0..n-1], candBloomU, candHCell, candChildCount; returns candCount.
  (func (export "prep_cells")
    (param $camCellS f64) (param $camCellU f64) (param $cellsAround f64) (param $actualCellS f64)
    (param $C f64) (param $uLimit f64) (param $spawnThresh f64) (param $maxPerBloom i32)
    (param $windowPairs i32) (param $seedLo i32) (param $seedHi i32)
    (result i32)
    (local $seed64 i64) (local $seedBig i64)
    (local $ringDist i32) (local $dcu i32) (local $dcs i32) (local $maxAbs i32)
    (local $cu f64) (local $cellCenterU f64) (local $cs f64) (local $cellCenterS f64)
    (local $hCell i64) (local $jS f64) (local $jU f64) (local $bloomS f64) (local $bloomU f64)
    (local $bloomCount i32) (local $b i32) (local $validChildren i32)
    (local $hB i64) (local $jellyS f64) (local $jellyU f64) (local $driftSpan f64)
    (local $candCount i32) (local $off8 i32) (local $off4 i32) (local $maxPerBloomMinus1 f64)

    (local.set $seed64
      (i64.or
        (i64.extend_i32_u (local.get $seedLo))
        (i64.shl (i64.extend_i32_u (local.get $seedHi)) (i64.const 32))
      )
    )
    (local.set $seedBig (i64.mul (local.get $seed64) (i64.const 0x632be59bd9b4e019)))
    (local.set $maxPerBloomMinus1 (f64.convert_i32_s (i32.sub (local.get $maxPerBloom) (i32.const 1))))

    (local.set $ringDist (i32.const 0))
    (loop $ring_loop
      (if (i32.le_s (local.get $ringDist) (i32.const 7))
        (then
          (local.set $dcu (i32.sub (i32.const 0) (local.get $ringDist)))
          (loop $dcu_loop
            (if (i32.le_s (local.get $dcu) (local.get $ringDist))
              (then
                (local.set $dcs (i32.sub (i32.const 0) (local.get $ringDist)))
                (loop $dcs_loop
                  (if (i32.le_s (local.get $dcs) (local.get $ringDist))
                    (then
                      (block $next_cell
                        ;; max(|dcs|, |dcu|) == ringDist and disc check dcs^2 + dcu^2 <= 56.25
                        (local.set $off4 (if (result i32) (i32.lt_s (local.get $dcs) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $dcs))) (else (local.get $dcs))))
                        (local.set $maxAbs (if (result i32) (i32.lt_s (local.get $dcu) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $dcu))) (else (local.get $dcu))))
                        (local.set $maxAbs (if (result i32) (i32.gt_s (local.get $off4) (local.get $maxAbs)) (then (local.get $off4)) (else (local.get $maxAbs))))
                        (br_if $next_cell (i32.ne (local.get $maxAbs) (local.get $ringDist)))
                        (br_if $next_cell
                          (f64.gt
                            (f64.convert_i32_s (i32.add (i32.mul (local.get $dcs) (local.get $dcs)) (i32.mul (local.get $dcu) (local.get $dcu))))
                            (f64.const 56.25)
                          )
                        )

                        (local.set $cu (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $dcu))))
                        (local.set $cellCenterU (f64.mul (f64.add (local.get $cu) (f64.const 0.5)) (f64.const 32.0)))
                        (br_if $next_cell (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $uLimit)))

                        (local.set $cs (call $floor_mod (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dcs))) (local.get $cellsAround)))
                        (local.set $cellCenterS (f64.mul (f64.add (local.get $cs) (f64.const 0.5)) (local.get $actualCellS)))
                        (br_if $next_cell (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $cellCenterS)))

                        (local.set $hCell
                          (call $mix64
                            (i64.xor
                              (i64.xor
                                (local.get $seedBig)
                                (i64.mul (i64.trunc_f64_s (local.get $cs)) (i64.const 0x9e3779b185ebca87))
                              )
                              (i64.mul
                                (i64.add (i64.trunc_f64_s (local.get $cu)) (i64.const 0x400000))
                                (i64.const 0xc2b2ae3d27d4eb4f)
                              )
                            )
                          )
                        )
                        (br_if $next_cell (f64.gt (call $u01 (local.get $hCell)) (local.get $spawnThresh)))

                        (local.set $jS (f64.mul (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x11)))) (f64.const 0.5)) (local.get $actualCellS)) (f64.const 0.62)))
                        (local.set $jU (f64.mul (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x22)))) (f64.const 0.5)) (f64.const 32.0)) (f64.const 0.62)))
                        (local.set $bloomS (call $floor_mod (f64.add (local.get $cellCenterS) (local.get $jS)) (local.get $C)))
                        (local.set $bloomU (f64.add (local.get $cellCenterU) (local.get $jU)))
                        (br_if $next_cell (f64.gt (f64.abs (local.get $bloomU)) (local.get $uLimit)))
                        (br_if $next_cell (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $bloomS)))

                        ;; Pre-count valid children passing uLimit & Option B glass check
                        (local.set $bloomCount
                          (i32.add
                            (i32.const 2)
                            (i32.trunc_f64_s
                              (f64.floor
                                (f64.mul
                                  (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x44))))
                                  (local.get $maxPerBloomMinus1)
                                )
                              )
                            )
                          )
                        )
                        (local.set $validChildren (i32.const 0))
                        (local.set $b (i32.const 0))
                        (loop $child_count_loop
                          (if (i32.lt_s (local.get $b) (local.get $bloomCount))
                            (then
                              (block $next_b
                                (local.set $hB
                                  (call $mix64
                                    (i64.xor
                                      (local.get $hCell)
                                      (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const 0x94d049bb133111eb))
                                    )
                                  )
                                )
                                (local.set $jellyS
                                  (call $floor_mod
                                    (f64.add (local.get $bloomS) (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.5)) (f64.const 14.0)))
                                    (local.get $C)
                                  )
                                )
                                (local.set $jellyU
                                  (f64.add (local.get $bloomU) (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 14.0)))
                                )
                                (br_if $next_b (f64.gt (f64.abs (local.get $jellyU)) (local.get $uLimit)))
                                (local.set $driftSpan (f64.add (f64.const 2.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 3.0))))
                                (br_if $next_b (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $jellyS)))
                                (br_if $next_b (call $is_in_window (local.get $windowPairs) (local.get $C) (call $floor_mod (f64.add (local.get $jellyS) (local.get $driftSpan)) (local.get $C))))
                                (br_if $next_b (call $is_in_window (local.get $windowPairs) (local.get $C) (call $floor_mod (f64.sub (local.get $jellyS) (local.get $driftSpan)) (local.get $C))))
                                (local.set $validChildren (i32.add (local.get $validChildren) (i32.const 1)))
                              )
                              (local.set $b (i32.add (local.get $b) (i32.const 1)))
                              (br $child_count_loop)
                            )
                          )
                        )

                        (if (i32.lt_s (local.get $candCount) (i32.const 256))
                          (then
                            (local.set $off8 (i32.shl (local.get $candCount) (i32.const 3)))
                            (f64.store offset=0 (local.get $off8) (local.get $bloomS))
                            (f64.store offset=2048 (local.get $off8) (local.get $bloomU))
                            (i64.store offset=4096 (local.get $off8) (local.get $hCell))
                            (i32.store offset=6144 (i32.shl (local.get $candCount) (i32.const 2)) (local.get $validChildren))
                            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                          )
                        )
                      )
                      (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
                      (br $dcs_loop)
                    )
                  )
                )
                (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
                (br $dcu_loop)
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

  ;; Phase B: expand accepted blooms into SoA cache rec*[0..recCount-1]
  (func (export "expand_blooms")
    (param $accCount i32) (param $C f64) (param $uLimit f64) (param $maxPerBloom i32) (param $windowPairs i32)
    (result i32)
    (local $a i32) (local $candIdx i32) (local $candOff8 i32)
    (local $bloomS f64) (local $bloomU f64) (local $hCell i64) (local $hC f64)
    (local $bloomDriftAngle f64) (local $bloomCount i32) (local $maxSafeDepth f64)
    (local $b i32) (local $hB i64) (local $jellyS f64) (local $jellyU f64) (local $driftSpan f64)
    (local $depthBelow f64) (local $recCount i32) (local $recOff8 i32) (local $maxPerBloomMinus1 f64)
    (local $pulseRange f64)

    (local.set $maxPerBloomMinus1 (f64.convert_i32_s (i32.sub (local.get $maxPerBloom) (i32.const 1))))
    (local.set $pulseRange (f64.sub (f64.const 0.32) (f64.const 0.18)))

    (loop $acc_loop
      (if (i32.and (i32.lt_s (local.get $a) (local.get $accCount)) (i32.lt_s (local.get $recCount) (i32.const 192)))
        (then
          (local.set $candIdx (i32.load offset=7168 (i32.shl (local.get $a) (i32.const 2))))
          (local.set $candOff8 (i32.shl (local.get $candIdx) (i32.const 3)))
          (local.set $bloomS (f64.load offset=0 (local.get $candOff8)))
          (local.set $bloomU (f64.load offset=2048 (local.get $candOff8)))
          (local.set $hCell (i64.load offset=4096 (local.get $candOff8)))
          (local.set $hC (f64.load offset=8192 (i32.shl (local.get $a) (i32.const 3))))

          (local.set $bloomDriftAngle (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x33)))) (f64.const 6.283185307179586)))
          (local.set $bloomCount
            (i32.add
              (i32.const 2)
              (i32.trunc_f64_s
                (f64.floor (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hCell) (i64.const 0x44)))) (local.get $maxPerBloomMinus1)))
              )
            )
          )
          (local.set $maxSafeDepth (f64.min (f64.const 3.05) (f64.max (f64.const 0.45) (f64.sub (f64.abs (local.get $hC)) (f64.const 0.5)))))

          (local.set $b (i32.const 0))
          (loop $b_loop
            (if (i32.and (i32.lt_s (local.get $b) (local.get $bloomCount)) (i32.lt_s (local.get $recCount) (i32.const 192)))
              (then
                (block $next_child
                  (local.set $hB
                    (call $mix64
                      (i64.xor
                        (local.get $hCell)
                        (i64.mul (i64.extend_i32_s (i32.add (local.get $b) (i32.const 1))) (i64.const 0x94d049bb133111eb))
                      )
                    )
                  )
                  (local.set $jellyS
                    (call $floor_mod
                      (f64.add (local.get $bloomS) (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x01)))) (f64.const 0.5)) (f64.const 14.0)))
                      (local.get $C)
                    )
                  )
                  (local.set $jellyU
                    (f64.add (local.get $bloomU) (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x02)))) (f64.const 0.5)) (f64.const 14.0)))
                  )
                  (br_if $next_child (f64.gt (f64.abs (local.get $jellyU)) (local.get $uLimit)))
                  (local.set $driftSpan (f64.add (f64.const 2.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x03)))) (f64.const 3.0))))
                  (br_if $next_child (call $is_in_window (local.get $windowPairs) (local.get $C) (local.get $jellyS)))
                  (br_if $next_child (call $is_in_window (local.get $windowPairs) (local.get $C) (call $floor_mod (f64.add (local.get $jellyS) (local.get $driftSpan)) (local.get $C))))
                  (br_if $next_child (call $is_in_window (local.get $windowPairs) (local.get $C) (call $floor_mod (f64.sub (local.get $jellyS) (local.get $driftSpan)) (local.get $C))))

                  (local.set $depthBelow
                    (f64.add (f64.const 0.45) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x04)))) (f64.sub (local.get $maxSafeDepth) (f64.const 0.45))))
                  )

                  (local.set $recOff8 (i32.shl (local.get $recCount) (i32.const 3)))
                  (f64.store offset=10240 (local.get $recOff8) (local.get $jellyS))
                  (f64.store offset=11776 (local.get $recOff8) (local.get $jellyU))
                  (f64.store offset=13312 (local.get $recOff8) (f64.neg (local.get $depthBelow)))
                  (f64.store offset=14848 (local.get $recOff8) (local.get $driftSpan))
                  (f64.store offset=16384 (local.get $recOff8) (f64.add (f64.const 0.78) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x05)))) (f64.const 0.68))))
                  (f64.store offset=17920 (local.get $recOff8) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x06)))))
                  (f64.store offset=19456 (local.get $recOff8) (f64.add (f64.const 0.18) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x07)))) (local.get $pulseRange))))
                  (f64.store offset=20992 (local.get $recOff8) (f64.add (local.get $bloomDriftAngle) (f64.mul (f64.sub (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x08)))) (f64.const 0.5)) (f64.const 0.55))))
                  (f64.store offset=22528 (local.get $recOff8) (call $u01 (call $mix64 (i64.xor (local.get $hB) (i64.const 0x09)))))

                  (local.set $recCount (i32.add (local.get $recCount) (i32.const 1)))
                )
                (local.set $b (i32.add (local.get $b) (i32.const 1)))
                (br $b_loop)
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

  ;; Phase C (warm 60 Hz): wrap filter, top-cap selection sort, & 12-float f32 packing.
  (func (export "pack_instances")
    (param $recCount i32) (param $camAbsS f64) (param $camU f64) (param $C f64) (param $maxR f64) (param $cap i32)
    (result i32)
    (local $n i32) (local $i i32) (local $j i32) (local $off8 i32) (local $off4 i32)
    (local $halfC f64) (local $maxRSq f64) (local $ds f64) (local $du f64) (local $dSq f64)
    (local $candCount i32) (local $visibleCount i32)
    (local $best i32) (local $bestD f32) (local $d f32) (local $ti i32) (local $td f32)
    (local $idx i32) (local $idxOff8 i32) (local $dist f64) (local $distFade f64) (local $base i32)
    (local $far0 f64)

    (if (i32.le_s (local.get $recCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 192) (local.get $recCount) (i32.gt_s (local.get $recCount) (i32.const 192))))
    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $C)))
    (local.set $maxRSq (f64.mul (local.get $maxR) (local.get $maxR)))

    (loop $filter_loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ds (call $wrap_delta_s (local.get $camAbsS) (f64.load offset=10240 (local.get $off8)) (local.get $C) (local.get $halfC)))
          (local.set $du (f64.sub (f64.load offset=11776 (local.get $off8)) (local.get $camU)))
          (local.set $dSq (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (if (f64.le (local.get $dSq) (local.get $maxRSq))
            (then
              (f64.store offset=25600 (local.get $off8) (local.get $ds))
              (f64.store offset=27136 (local.get $off8) (local.get $du))
              (local.set $off4 (i32.shl (local.get $candCount) (i32.const 2)))
              (i32.store offset=24064 (local.get $off4) (local.get $i))
              (f32.store offset=24832 (local.get $off4) (f32.demote_f64 (local.get $dSq)))
              (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $filter_loop)
        )
      )
    )

    (if (i32.le_s (local.get $candCount) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $visibleCount (select (local.get $candCount) (local.get $cap) (i32.lt_s (local.get $candCount) (local.get $cap))))

    (if (i32.gt_s (local.get $candCount) (local.get $cap))
      (then
        (local.set $i (i32.const 0))
        (loop $sort_outer
          (if (i32.lt_s (local.get $i) (local.get $visibleCount))
            (then
              (local.set $best (local.get $i))
              (local.set $bestD (f32.load offset=24832 (i32.shl (local.get $i) (i32.const 2))))
              (local.set $j (i32.add (local.get $i) (i32.const 1)))
              (loop $sort_inner
                (if (i32.lt_s (local.get $j) (local.get $candCount))
                  (then
                    (local.set $d (f32.load offset=24832 (i32.shl (local.get $j) (i32.const 2))))
                    (if (f32.lt (local.get $d) (local.get $bestD))
                      (then
                        (local.set $bestD (local.get $d))
                        (local.set $best (local.get $j))
                      )
                    )
                    (local.set $j (i32.add (local.get $j) (i32.const 1)))
                    (br $sort_inner)
                  )
                )
              )
              (if (i32.ne (local.get $best) (local.get $i))
                (then
                  (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
                  (local.set $j (i32.shl (local.get $best) (i32.const 2)))
                  (local.set $ti (i32.load offset=24064 (local.get $off4)))
                  (i32.store offset=24064 (local.get $off4) (i32.load offset=24064 (local.get $j)))
                  (i32.store offset=24064 (local.get $j) (local.get $ti))
                  (local.set $td (f32.load offset=24832 (local.get $off4)))
                  (f32.store offset=24832 (local.get $off4) (local.get $bestD))
                  (f32.store offset=24832 (local.get $j) (local.get $td))
                )
              )
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $sort_outer)
            )
          )
        )
      )
    )

    (local.set $far0 (f64.mul (local.get $maxR) (f64.const 0.65)))
    (local.set $i (i32.const 0))
    (loop $pack_loop
      (if (i32.lt_s (local.get $i) (local.get $visibleCount))
        (then
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $idx (i32.load offset=24064 (local.get $off4)))
          (local.set $idxOff8 (i32.shl (local.get $idx) (i32.const 3)))
          (local.set $dist (f64.sqrt (f64.promote_f32 (f32.load offset=24832 (local.get $off4)))))
          (local.set $distFade
            (f64.mul
              (call $smoothstep (f64.const 2.0) (f64.const 7.0) (local.get $dist))
              (f64.sub (f64.const 1.0) (call $smoothstep (local.get $far0) (local.get $maxR) (local.get $dist)))
            )
          )
          ;; base = i * 48 bytes (12 f32s * 4)
          (local.set $base (i32.mul (local.get $i) (i32.const 48)))
          (f32.store offset=28672 (local.get $base) (f32.demote_f64 (f64.load offset=25600 (local.get $idxOff8))))
          (f32.store offset=28676 (local.get $base) (f32.demote_f64 (f64.load offset=27136 (local.get $idxOff8))))
          (f32.store offset=28680 (local.get $base) (f32.demote_f64 (f64.load offset=13312 (local.get $idxOff8))))
          (f32.store offset=28684 (local.get $base) (f32.demote_f64 (f64.load offset=14848 (local.get $idxOff8))))
          (f32.store offset=28688 (local.get $base) (f32.demote_f64 (f64.load offset=16384 (local.get $idxOff8))))
          (f32.store offset=28692 (local.get $base) (f32.demote_f64 (f64.load offset=17920 (local.get $idxOff8))))
          (f32.store offset=28696 (local.get $base) (f32.demote_f64 (f64.load offset=19456 (local.get $idxOff8))))
          (f32.store offset=28700 (local.get $base) (f32.demote_f64 (f64.load offset=20992 (local.get $idxOff8))))
          (f32.store offset=28704 (local.get $base) (f32.demote_f64 (f64.load offset=22528 (local.get $idxOff8))))
          (f32.store offset=28708 (local.get $base) (f32.demote_f64 (local.get $distFade)))
          (f32.store offset=28712 (local.get $base) (f32.const 0.0))
          (f32.store offset=28716 (local.get $base) (f32.const 0.0))

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $pack_loop)
        )
      )
    )
    (local.get $visibleCount)
  )
)

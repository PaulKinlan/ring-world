;; Hand-written WebAssembly Text (WAT) Space-Tethers cell scanner, anchor builder, and
;; top-K insertion-sorted GPU instance packer for @arcward/render (`space-tethers`, #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 B, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async APIs.
;;
;; Memory layout (1 static page = 65,536 bytes, MAX_CELLS = 256, MAX_CACHE = 128, MAX_OUT = 24):
;;   0     ..  2047 : CELL_S0[256] (f64)
;;   2048  ..  4095 : CELL_U0[256] (f64)
;;   4096  ..  6143 : CELL_S1[256] (f64)
;;   6144  ..  8191 : CELL_U1[256] (f64)
;;   8192  ..  9215 : CELL_CS[256] (i32)
;;   9216  .. 10239 : CELL_CU[256] (i32)
;;   10240 .. 10495 : CELL_HAS[256] (u8: bit 0 = cand0 valid, bit 1 = cand1 valid)
;;   10496 .. 10623 : PALETTES[4][4] (f64: r, g, b, pad)
;;   12288 .. 13311 : CACHE_WORLD_S[128] (f64)
;;   13312 .. 14335 : CACHE_WORLD_U[128] (f64)
;;   14336 .. 14847 : CACHE_BASE_H[128] (f32)
;;   14848 .. 15359 : CACHE_SPAN_H[128] (f32)
;;   15360 .. 15871 : CACHE_HALF_W[128] (f32)
;;   15872 .. 16383 : CACHE_PHASE[128] (f32)
;;   16384 .. 16895 : CACHE_SPEED[128] (f32)
;;   16896 .. 17023 : CACHE_AXIS_HUB[128] (u8)
;;   17408 .. 18943 : CACHE_TINT[128 * 3] (f32)
;;   19456 .. 19711 : DIST2[32] (f64)
;;   20480 .. 22015 : OUT_INSTANCES[32 * 12] (f32)

(module
  (memory (export "mem") 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi))))
    (f64.add (local.get $v) (f64.const 0.0)))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
        (f64.const 0.0)
        (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $hashU32 (param $x i32) (result i32)
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))) (i32.const 0x7feb352d)))
    (local.set $x (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))) (i32.const -2073254261)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))

  (func $hashCell (param $seedU32 i32) (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor
          (i32.xor
            (local.get $seedU32)
            (i32.mul (local.get $cs) (i32.const -1640531535)))
          (i32.mul (local.get $cu) (i32.const -2048144777)))
        (i32.mul (local.get $salt) (i32.const -1028477379)))))

  (func $toUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.960464477539063e-08)))

  (func $isStripWindow (param $sNorm f64) (param $pairsF f64) (result i32)
    (local $f f64)
    (local $x f64)
    (local $p f64)
    (local.set $f (local.get $sNorm))
    (if (f64.lt (local.get $f) (f64.const 0.0))
      (then
        (local.set $f (f64.add (local.get $f) (f64.const 1.0)))
        (if (f64.eq (local.get $f) (f64.const 1.0))
          (then (local.set $f (f64.const 0.0))))))
    (if (f64.ge (local.get $f) (f64.const 1.0))
      (then (local.set $f (f64.sub (local.get $f) (f64.const 1.0)))))
    (local.set $x (f64.mul (local.get $f) (local.get $pairsF)))
    (local.set $p (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (f64.ge (local.get $p) (f64.const 0.5)))

  (func $floorModC (param $x f64) (param $C f64) (result f64)
    (local $r f64)
    (local.set $r (local.get $x))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $C)))
        (if (f64.eq (local.get $r) (local.get $C))
          (then (local.set $r (f64.const 0.0))))))
    (if (f64.ge (local.get $r) (local.get $C))
      (then (local.set $r (f64.sub (local.get $r) (local.get $C)))))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $isExcludedWindow (param $worldS f64) (param $C f64) (param $pairs i32) (param $dHalf f64) (param $dFull f64) (result i32)
    (local $sNorm f64)
    (local $pairsF f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (local.get $worldS) (local.get $C)))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))
    (if (call $isStripWindow (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.add (local.get $sNorm) (local.get $dHalf)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.sub (local.get $sNorm) (local.get $dHalf)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.add (local.get $sNorm) (local.get $dFull)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStripWindow (f64.sub (local.get $sNorm) (local.get $dFull)) (local.get $pairsF)))

  (func $deltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $rawDt f64)
    (local $dt f64)
    (local $halfC f64)
    (local $d f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $rawDt (f64.sub (local.get $bts0) (local.get $ats0)))
    (local.set $dt
      (f64.sub
        (local.get $rawDt)
        (f64.mul (f64.trunc (f64.div (local.get $rawDt) (local.get $tiles))) (local.get $tiles))))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))

    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $d (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (local.get $as))))
    (local.set $d
      (f64.sub (local.get $d) (f64.mul (f64.trunc (f64.div (local.get $d) (local.get $C))) (local.get $C))))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C)))))))
    (f64.add (local.get $d) (f64.const 0.0)))

  ;; Scans (dcs, dcu) grid, computes candidate coordinates (k=0, 1) & Option B exclusion,
  ;; and populates CELL_*. Returns number of active cells (<= 256).
  (func (export "prepareCells")
    (param $centerCellSF f64)
    (param $centerCellUF f64)
    (param $cellCountSF f64)
    (param $minDcs i32)
    (param $maxDcs i32)
    (param $radU i32)
    (param $cellSizeS f64)
    (param $cellCullR2 f64)
    (param $C f64)
    (param $halfWidth f64)
    (param $seedU32 i32)
    (param $pairs i32)
    (param $dHalf f64)
    (param $dFull f64)
    (result i32)

    (local $centerCellS i64)
    (local $centerCellU i64)
    (local $cellCountS i64)
    (local $dcs i32)
    (local $dcu i32)
    (local $cs i64)
    (local $csI i32)
    (local $cu i64)
    (local $cuI i32)
    (local $minCellDs f64)
    (local $minCellDs2 f64)
    (local $minCellDu f64)
    (local $candS0 f64)
    (local $candU0 f64)
    (local $candS1 f64)
    (local $candU1 f64)
    (local $has i32)
    (local $hasHalfW i32)
    (local $count i32)
    (local $off8 i32)
    (local $off4 i32)

    (local.set $centerCellS (i64.trunc_f64_s (local.get $centerCellSF)))
    (local.set $centerCellU (i64.trunc_f64_s (local.get $centerCellUF)))
    (local.set $cellCountS (i64.trunc_f64_s (local.get $cellCountSF)))
    (local.set $hasHalfW (f64.gt (local.get $halfWidth) (f64.const 0.0)))
    (local.set $count (i32.const 0))

    (local.set $dcs (local.get $minDcs))
    (block $dcsDone
      (loop $dcsLp
        (br_if $dcsDone (i32.gt_s (local.get $dcs) (local.get $maxDcs)))
        (local.set $cs
          (i64.rem_s
            (i64.add
              (i64.rem_s
                (i64.add (local.get $centerCellS) (i64.extend_i32_s (local.get $dcs)))
                (local.get $cellCountS))
              (local.get $cellCountS))
            (local.get $cellCountS)))
        (local.set $csI (i32.wrap_i64 (local.get $cs)))
        (local.set $minCellDs
          (f64.mul
            (f64.max (f64.const 0.0) (f64.sub (f64.abs (f64.convert_i32_s (local.get $dcs))) (f64.const 1.0)))
            (local.get $cellSizeS)))
        (local.set $minCellDs2 (f64.mul (local.get $minCellDs) (local.get $minCellDs)))

        (local.set $dcu (i32.sub (i32.const 0) (local.get $radU)))
        (block $dcuDone
          (loop $dcuLp
            (br_if $dcuDone
              (i32.or (i32.gt_s (local.get $dcu) (local.get $radU)) (i32.ge_s (local.get $count) (i32.const 256))))
            (local.set $minCellDu
              (f64.mul
                (f64.max (f64.const 0.0) (f64.sub (f64.abs (f64.convert_i32_s (local.get $dcu))) (f64.const 1.0)))
                (f64.const 2400.0)))
            (if (f64.le (f64.add (local.get $minCellDs2) (f64.mul (local.get $minCellDu) (local.get $minCellDu))) (local.get $cellCullR2))
              (then
                (local.set $cu (i64.add (local.get $centerCellU) (i64.extend_i32_s (local.get $dcu))))
                (local.set $cuI (i32.wrap_i64 (local.get $cu)))
                (if (f64.lt (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 1))) (f64.const 0.48))
                  (then
                    (local.set $has (i32.const 0))
                    ;; Candidate k = 0
                    (local.set $candS0
                      (call $floorModC
                        (f64.mul
                          (f64.add
                            (f64.convert_i64_s (local.get $cs))
                            (f64.add (f64.const 0.14) (f64.mul (f64.const 0.72) (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 10))))))
                          (local.get $cellSizeS))
                        (local.get $C)))
                    (local.set $candU0
                      (f64.mul
                        (f64.add
                          (f64.convert_i64_s (local.get $cu))
                          (f64.add (f64.const 0.14) (f64.mul (f64.const 0.72) (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 11))))))
                        (f64.const 2400.0)))
                    (if (i32.eqz (i32.and (local.get $hasHalfW) (f64.gt (f64.abs (local.get $candU0)) (local.get $halfWidth))))
                      (then
                        (if (i32.eqz (call $isExcludedWindow (local.get $candS0) (local.get $C) (local.get $pairs) (local.get $dHalf) (local.get $dFull)))
                          (then (local.set $has (i32.or (local.get $has) (i32.const 1)))))))

                    ;; Candidate k = 1
                    (local.set $candS1
                      (call $floorModC
                        (f64.mul
                          (f64.add
                            (f64.convert_i64_s (local.get $cs))
                            (f64.add (f64.const 0.14) (f64.mul (f64.const 0.72) (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 12))))))
                          (local.get $cellSizeS))
                        (local.get $C)))
                    (local.set $candU1
                      (f64.mul
                        (f64.add
                          (f64.convert_i64_s (local.get $cu))
                          (f64.add (f64.const 0.14) (f64.mul (f64.const 0.72) (call $toUnit (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 13))))))
                        (f64.const 2400.0)))
                    (if (i32.eqz (i32.and (local.get $hasHalfW) (f64.gt (f64.abs (local.get $candU1)) (local.get $halfWidth))))
                      (then
                        (if (i32.eqz (call $isExcludedWindow (local.get $candS1) (local.get $C) (local.get $pairs) (local.get $dHalf) (local.get $dFull)))
                          (then (local.set $has (i32.or (local.get $has) (i32.const 2)))))))

                    (if (local.get $has)
                      (then
                        (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
                        (local.set $off4 (i32.shl (local.get $count) (i32.const 2)))
                        (f64.store offset=0 (local.get $off8) (local.get $candS0))
                        (f64.store offset=2048 (local.get $off8) (local.get $candU0))
                        (f64.store offset=4096 (local.get $off8) (local.get $candS1))
                        (f64.store offset=6144 (local.get $off8) (local.get $candU1))
                        (i32.store offset=8192 (local.get $off4) (local.get $csI))
                        (i32.store offset=9216 (local.get $off4) (local.get $cuI))
                        (i32.store8 offset=10240 (local.get $count) (local.get $has))
                        (local.set $count (i32.add (local.get $count) (i32.const 1)))))))))

            (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
            (br $dcuLp)))
        (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
        (br $dcsLp)))
    (local.get $count))

  ;; Commits winning highland anchor into CACHE_* slot `$cachedIdx`.
  (func (export "commitAnchor")
    (param $cellIdx i32)
    (param $cachedIdx i32)
    (param $bestK i32)
    (param $bestH f64)
    (param $R f64)
    (param $capped i32)
    (param $seedU32 i32)

    (local $cell8 i32)
    (local $cell4 i32)
    (local $c8 i32)
    (local $c4 i32)
    (local $cs i32)
    (local $cu i32)
    (local $bestS f64)
    (local $bestU f64)
    (local $hSpan f64)
    (local $hPhase f64)
    (local $hStyle i32)
    (local $spanH f64)
    (local $topHubH f64)
    (local $pBase i32)
    (local $tBase i32)

    (local.set $cell8 (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $cell4 (i32.shl (local.get $cellIdx) (i32.const 2)))
    (if (local.get $bestK)
      (then
        (local.set $bestS (f64.load offset=4096 (local.get $cell8)))
        (local.set $bestU (f64.load offset=6144 (local.get $cell8))))
      (else
        (local.set $bestS (f64.load offset=0 (local.get $cell8)))
        (local.set $bestU (f64.load offset=2048 (local.get $cell8)))))

    (local.set $cs (i32.load offset=8192 (local.get $cell4)))
    (local.set $cu (i32.load offset=9216 (local.get $cell4)))
    (local.set $hSpan (call $toUnit (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.add (i32.const 30) (local.get $bestK)))))
    (local.set $hPhase (call $toUnit (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.add (i32.const 40) (local.get $bestK)))))
    (local.set $hStyle (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.add (i32.const 50) (local.get $bestK))))

    (if (local.get $capped)
      (then
        (local.set $topHubH (f64.min (f64.mul (local.get $R) (f64.const 0.96)) (f64.const 8000.0)))
        (local.set $spanH (call $clamp (f64.sub (local.get $topHubH) (local.get $bestH)) (f64.const 120.0) (f64.const 8000.0))))
      (else
        (local.set $spanH
          (call $clamp
            (f64.min
              (f64.mul (local.get $R) (f64.const 0.14))
              (f64.add (f64.const 4800.0) (f64.mul (local.get $hSpan) (f64.const 3200.0))))
            (f64.const 1400.0)
            (f64.const 8000.0)))))

    (local.set $c8 (i32.shl (local.get $cachedIdx) (i32.const 3)))
    (local.set $c4 (i32.shl (local.get $cachedIdx) (i32.const 2)))
    (f64.store offset=12288 (local.get $c8) (local.get $bestS))
    (f64.store offset=13312 (local.get $c8) (local.get $bestU))
    (f32.store offset=14336 (local.get $c4) (f32.demote_f64 (local.get $bestH)))
    (f32.store offset=14848 (local.get $c4) (f32.demote_f64 (local.get $spanH)))
    (f32.store offset=15360 (local.get $c4)
      (f32.demote_f64 (f64.add (f64.const 2.8) (f64.mul (call $toUnit (local.get $hStyle)) (f64.const 1.8)))))
    (f32.store offset=15872 (local.get $c4) (f32.demote_f64 (local.get $hPhase)))
    (f32.store offset=16384 (local.get $c4)
      (f32.demote_f64
        (f64.add
          (f64.const 0.78)
          (f64.mul (call $toUnit (call $hashU32 (i32.xor (local.get $hStyle) (i32.const 0x517cc1b7)))) (f64.const 0.44)))))
    (i32.store8 offset=16896 (local.get $cachedIdx) (i32.ne (local.get $capped) (i32.const 0)))

    (local.set $pBase (i32.shl (i32.and (local.get $hStyle) (i32.const 3)) (i32.const 5)))
    (local.set $tBase (i32.mul (local.get $cachedIdx) (i32.const 12)))
    (f32.store offset=17408 (local.get $tBase) (f32.demote_f64 (f64.load offset=10496 (local.get $pBase))))
    (f32.store offset=17412 (local.get $tBase) (f32.demote_f64 (f64.load offset=10504 (local.get $pBase))))
    (f32.store offset=17416 (local.get $tBase) (f32.demote_f64 (f64.load offset=10512 (local.get $pBase)))))

  ;; Packs top-K nearest cached space tethers into OUT_INSTANCES on cold & warm frames.
  (func (export "packVisible")
    (param $cachedCount i32)
    (param $cap i32)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $C f64)
    (param $maxDist2 f64)
    (param $fadeStartM f64)
    (param $safeDrawDist f64)
    (param $conditionGain f64)
    (result i32)

    (local $i i32)
    (local $count i32)
    (local $c8 i32)
    (local $c4 i32)
    (local $tBase i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $ts0 f64)
    (local $sOff f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $distM f64)
    (local $fadeAlpha f64)
    (local $insertAt i32)
    (local $dstBase i32)
    (local $srcBase i32)
    (local $f i32)

    (local.set $i (i32.const 0))
    (local.set $count (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $cachedCount)))
        (local.set $c8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $worldS (f64.load offset=12288 (local.get $c8)))
        (local.set $worldU (f64.load offset=13312 (local.get $c8)))
        (local.set $ts0 (f64.floor (f64.div (local.get $worldS) (f64.const 64.0))))
        (local.set $sOff (f64.sub (local.get $worldS) (f64.mul (local.get $ts0) (f64.const 64.0))))
        (local.set $ds (call $deltaAlong (local.get $camTs0) (local.get $camS) (local.get $ts0) (local.get $sOff) (local.get $C)))
        (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
        (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))

        (if (i32.and (f64.ge (local.get $dist2) (f64.const 900.0)) (f64.le (local.get $dist2) (local.get $maxDist2)))
          (then
            (local.set $distM (f64.sqrt (local.get $dist2)))
            (local.set $fadeAlpha
              (f64.mul
                (f64.mul
                  (f64.sub (f64.const 1.0) (call $smoothstep (local.get $fadeStartM) (local.get $safeDrawDist) (local.get $distM)))
                  (call $smoothstep (f64.const 30.0) (f64.const 140.0) (local.get $distM)))
                (local.get $conditionGain)))
            (if (f64.gt (local.get $fadeAlpha) (f64.const 1e-4))
              (then
                (local.set $insertAt (local.get $count))
                (if (i32.lt_s (local.get $count) (local.get $cap))
                  (then
                    (local.set $count (i32.add (local.get $count) (i32.const 1))))
                  (else
                    (if (f64.ge (local.get $dist2) (f64.load offset=19456 (i32.shl (i32.sub (local.get $cap) (i32.const 1)) (i32.const 3))))
                      (then (local.set $insertAt (i32.const -1)))
                      (else (local.set $insertAt (i32.sub (local.get $cap) (i32.const 1)))))))

                (if (i32.ge_s (local.get $insertAt) (i32.const 0))
                  (then
                    (block $shiftDone
                      (loop $shiftLp
                        (br_if $shiftDone (i32.le_s (local.get $insertAt) (i32.const 0)))
                        (local.set $c8 (i32.shl (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 3)))
                        (br_if $shiftDone (f64.ge (local.get $dist2) (f64.load offset=19456 (local.get $c8))))
                        (f64.store offset=19456 (i32.shl (local.get $insertAt) (i32.const 3)) (f64.load offset=19456 (local.get $c8)))
                        (local.set $dstBase (i32.mul (local.get $insertAt) (i32.const 48)))
                        (local.set $srcBase (i32.mul (i32.sub (local.get $insertAt) (i32.const 1)) (i32.const 48)))
                        (local.set $f (i32.const 0))
                        (block $cpDone
                          (loop $cpLp
                            (br_if $cpDone (i32.ge_s (local.get $f) (i32.const 48)))
                            (f32.store offset=20480 (i32.add (local.get $dstBase) (local.get $f))
                              (f32.load offset=20480 (i32.add (local.get $srcBase) (local.get $f))))
                            (local.set $f (i32.add (local.get $f) (i32.const 4)))
                            (br $cpLp)))
                        (local.set $insertAt (i32.sub (local.get $insertAt) (i32.const 1)))
                        (br $shiftLp)))

                    (f64.store offset=19456 (i32.shl (local.get $insertAt) (i32.const 3)) (local.get $dist2))
                    (local.set $dstBase (i32.mul (local.get $insertAt) (i32.const 48)))
                    (local.set $c4 (i32.shl (local.get $i) (i32.const 2)))
                    (local.set $tBase (i32.mul (local.get $i) (i32.const 12)))

                    (f32.store offset=20480 (local.get $dstBase) (f32.demote_f64 (local.get $ds)))
                    (f32.store offset=20484 (local.get $dstBase) (f32.demote_f64 (local.get $du)))
                    (f32.store offset=20488 (local.get $dstBase) (f32.load offset=14336 (local.get $c4)))
                    (f32.store offset=20492 (local.get $dstBase) (f32.load offset=14848 (local.get $c4)))
                    (f32.store offset=20496 (local.get $dstBase) (f32.load offset=15360 (local.get $c4)))
                    (f32.store offset=20500 (local.get $dstBase) (f32.load offset=15872 (local.get $c4)))
                    (f32.store offset=20504 (local.get $dstBase) (f32.load offset=16384 (local.get $c4)))
                    (f32.store offset=20508 (local.get $dstBase) (f32.convert_i32_u (i32.load8_u offset=16896 (local.get $i))))
                    (f32.store offset=20512 (local.get $dstBase) (f32.load offset=17408 (local.get $tBase)))
                    (f32.store offset=20516 (local.get $dstBase) (f32.load offset=17412 (local.get $tBase)))
                    (f32.store offset=20520 (local.get $dstBase) (f32.load offset=17416 (local.get $tBase)))
                    (f32.store offset=20524 (local.get $dstBase) (f32.demote_f64 (local.get $fadeAlpha)))))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $count))
)

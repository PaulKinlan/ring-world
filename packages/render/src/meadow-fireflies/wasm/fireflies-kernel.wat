;; Hand-written WebAssembly Text (WAT) Meadow Fireflies placement & instance packing kernel
;; for @arcward/render (`packages/render/src/meadow-fireflies`, Paul Request #13, Refs #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 bytes, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async public APIs.
;;
;; Accelerates:
;;   1. Circular 11x11 cell grid scan + i64 Great-Ringworld wrap + Option B exclusion (`prepareCells`).
;;   2. Per-eligible-cell native i64 SplitMix64 PRNG expansion with 0 BigInt allocs (`evalCellAnchors`).
;;   3. Wrap-safe f64 deltaS + f32 instance packing across warm/cold frames (`packVisible`).
;;
;; Memory layout (1 static page = 65,536 bytes, WASM_MAX_CAP = 256):
;;   0     ..  1023 : CELL_S[128] (f64)
;;   1024  ..  2047 : CELL_U[128] (f64)
;;   2048  ..  3071 : CELL_CS[128] (i64)
;;   3072  ..  4095 : CELL_CU[128] (i64)
;;   4096  ..  6143 : ANCHOR_ABS_S[256] (f64)
;;   6144  ..  7167 : ANCHOR_U[256] (f32)
;;   7168  ..  8191 : ANCHOR_GROUND_H[256] (f32)
;;   8192  ..  9215 : ANCHOR_AGL[256] (f32)
;;   9216  .. 10239 : ANCHOR_DRIFT_R[256] (f32)
;;   10240 .. 11263 : ANCHOR_FREQ_HZ[256] (f32)
;;   11264 .. 12287 : ANCHOR_PHASE_RAD[256] (f32)
;;   12288 .. 13311 : ANCHOR_SIZE_M[256] (f32)
;;   13312 .. 14335 : ANCHOR_HUE_SEED[256] (f32)
;;   14336 .. 14591 : ANCHOR_KIND[256] (u8)
;;   16384 .. 28671 : OUT_INSTANCES[256 * 12] (f32)

(module
  (memory (export "mem") 1)

  ;; 64-bit SplitMix64 mixing function matching placement.ts `mix64` bit-for-bit.
  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const -7046029254386353131)))
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30)))
        (i64.const -4658895280553007687)))
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27)))
        (i64.const -7723592293110705685)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31))))

  ;; Converts 64-bit hash to [0, 1) f64 matching placement.ts `u01` bit-for-bit.
  (func $u01 (param $h i64) (result f64)
    (f64.div
      (f64.convert_i64_u
        (i64.and (i64.shr_u (local.get $h) (i64.const 11)) (i64.const 9007199254740991)))
      (f64.const 9007199254740992.0)))

  ;; Exact O'Neill Option B strip check on sNorm in (-1, 2) with margin <= 0.015.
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

  ;; Exact O'Neill Option B window-strip + margin exclusion for absS in [0, C).
  (func $isInOneillWindow (param $absS f64) (param $C f64) (param $bandPairs i32) (param $margin f64) (result i32)
    (local $sNorm f64)
    (local $pairsF f64)
    (if (i32.le_s (local.get $bandPairs) (i32.const 0))
      (then (return (i32.const 0))))
    (local.set $sNorm (f64.div (local.get $absS) (local.get $C)))
    (local.set $pairsF (f64.convert_i32_s (local.get $bandPairs)))
    (if (call $isStripWindow (local.get $sNorm) (local.get $pairsF))
      (then (return (i32.const 1))))
    (if (call $isStripWindow (f64.sub (local.get $sNorm) (local.get $margin)) (local.get $pairsF))
      (then (return (i32.const 1))))
    (call $isStripWindow (f64.add (local.get $sNorm) (local.get $margin)) (local.get $pairsF)))

  ;; Scans the circular 11x11 cell footprint with exact i64 cell indices (safe up to Great Ringworld),
  ;; filters Option B window strips & rim walls, and stores CELL_S/CELL_U/CELL_CS/CELL_CU.
  (func (export "prepareCells")
    (param $centerCellSF f64)
    (param $centerCellUF f64)
    (param $totalCellsSF f64)
    (param $cellStepS f64)
    (param $halfW f64)
    (param $C f64)
    (param $bandPairs i32)
    (param $margin f64)
    (result i32)

    (local $centerCellS i64)
    (local $centerCellU i64)
    (local $totalCellsS i64)
    (local $du i32)
    (local $ds i32)
    (local $cu i64)
    (local $cs i64)
    (local $cellU f64)
    (local $cellS f64)
    (local $uLimit f64)
    (local $hasHalfW i32)
    (local $count i32)
    (local $off8 i32)

    (local.set $centerCellS (i64.trunc_f64_s (local.get $centerCellSF)))
    (local.set $centerCellU (i64.trunc_f64_s (local.get $centerCellUF)))
    (local.set $totalCellsS (i64.trunc_f64_s (local.get $totalCellsSF)))
    (local.set $hasHalfW (f64.gt (local.get $halfW) (f64.const 0.0)))
    (local.set $uLimit (f64.sub (local.get $halfW) (f64.const 16.0)))
    (local.set $count (i32.const 0))

    (local.set $du (i32.const -5))
    (block $duDone
      (loop $duLp
        (br_if $duDone (i32.gt_s (local.get $du) (i32.const 5)))
        (local.set $cu (i64.add (local.get $centerCellU) (i64.extend_i32_s (local.get $du))))
        (local.set $cellU
          (f64.mul (f64.add (f64.convert_i64_s (local.get $cu)) (f64.const 0.5)) (f64.const 16.0)))
        (if (i32.eqz
              (i32.and
                (local.get $hasHalfW)
                (f64.gt (f64.abs (local.get $cellU)) (local.get $uLimit))))
          (then
            (local.set $ds (i32.const -5))
            (block $dsDone
              (loop $dsLp
                (br_if $dsDone (i32.gt_s (local.get $ds) (i32.const 5)))
                (if (i32.le_s
                      (i32.add
                        (i32.mul (local.get $ds) (local.get $ds))
                        (i32.mul (local.get $du) (local.get $du)))
                      (i32.const 27))
                  (then
                    (local.set $cs
                      (i64.rem_s
                        (i64.add
                          (i64.rem_s
                            (i64.add (local.get $centerCellS) (i64.extend_i32_s (local.get $ds)))
                            (local.get $totalCellsS))
                          (local.get $totalCellsS))
                        (local.get $totalCellsS)))
                    (local.set $cellS
                      (f64.mul (f64.add (f64.convert_i64_s (local.get $cs)) (f64.const 0.5)) (local.get $cellStepS)))
                    (if (i32.eqz (call $isInOneillWindow (local.get $cellS) (local.get $C) (local.get $bandPairs) (local.get $margin)))
                      (then
                        (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
                        (f64.store offset=0 (local.get $off8) (local.get $cellS))
                        (f64.store offset=1024 (local.get $off8) (local.get $cellU))
                        (i64.store offset=2048 (local.get $off8) (local.get $cs))
                        (i64.store offset=3072 (local.get $off8) (local.get $cu))
                        (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
                (local.set $ds (i32.add (local.get $ds) (i32.const 1)))
                (br $dsLp)))))
        (local.set $du (i32.add (local.get $du) (i32.const 1)))
        (br $duLp)))
    (local.get $count))

  ;; Expands 2–3 deterministic SplitMix64 particles for candidate cell `$cellIdx` given
  ;; verified `$groundH`, returning updated anchor `$count` (never exceeds `$cap`).
  (func (export "evalCellAnchors")
    (param $cellIdx i32)
    (param $count i32)
    (param $cap i32)
    (param $groundH f64)
    (param $seedLo i32)
    (param $seedHi i32)
    (param $C f64)
    (param $cellStepS f64)
    (param $bandPairs i32)
    (param $margin f64)
    (result i32)

    (local $off8 i32)
    (local $a8 i32)
    (local $a4 i32)
    (local $k i32)
    (local $seed i64)
    (local $cs i64)
    (local $cu i64)
    (local $cellS f64)
    (local $cellU f64)
    (local $cellKey i64)
    (local $hCell i64)
    (local $perCell i32)
    (local $hk i64)
    (local $h2 i64)
    (local $h3 i64)
    (local $offS f64)
    (local $offU f64)
    (local $anchorS f64)
    (local $roleRoll f64)
    (local $kind i32)
    (local $agl f64)
    (local $driftR f64)
    (local $freqHz f64)
    (local $sizeM f64)

    (if (i32.ge_s (local.get $count) (local.get $cap))
      (then (return (local.get $count))))

    (local.set $off8 (i32.shl (local.get $cellIdx) (i32.const 3)))
    (local.set $cellS (f64.load offset=0 (local.get $off8)))
    (local.set $cellU (f64.load offset=1024 (local.get $off8)))
    (local.set $cs (i64.load offset=2048 (local.get $off8)))
    (local.set $cu (i64.load offset=3072 (local.get $off8)))

    (local.set $seed
      (i64.or
        (i64.extend_i32_u (local.get $seedLo))
        (i64.shl (i64.extend_i32_u (local.get $seedHi)) (i64.const 32))))
    (local.set $cellKey
      (i64.xor
        (i64.xor
          (local.get $seed)
          (i64.mul (local.get $cs) (i64.const 5871781006564002453)))
        (i64.mul
          (i64.add (local.get $cu) (i64.const 1073741824))
          (i64.const 2685821657736338717))))
    (local.set $hCell (call $mix64 (local.get $cellKey)))
    (local.set $perCell
      (if (result i32) (f64.lt (call $u01 (local.get $hCell)) (f64.const 0.55))
        (then (i32.const 2))
        (else (i32.const 3))))

    (local.set $k (i32.const 0))
    (block $kDone
      (loop $kLp
        (br_if $kDone
          (i32.or
            (i32.ge_s (local.get $k) (local.get $perCell))
            (i32.ge_s (local.get $count) (local.get $cap))))

        (local.set $hk
          (call $mix64
            (i64.xor
              (local.get $hCell)
              (i64.mul
                (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1)))
                (i64.const -7723592293110705685)))))
        (local.set $h2
          (call $mix64 (i64.xor (local.get $hk) (i64.const -4658895280553007687))))
        (local.set $h3
          (call $mix64 (i64.xor (local.get $h2) (i64.const -7046029254386353131))))

        (local.set $offS
          (f64.mul
            (f64.mul (f64.sub (call $u01 (local.get $hk)) (f64.const 0.5)) (local.get $cellStepS))
            (f64.const 0.92)))
        (local.set $offU
          (f64.mul
            (f64.mul (f64.sub (call $u01 (local.get $h2)) (f64.const 0.5)) (f64.const 16.0))
            (f64.const 0.92)))

        ;; Exact floorMod(cellS + offS, C) with cellS in (0, C) and |offS| < 0.5*C.
        (local.set $anchorS (f64.add (local.get $cellS) (local.get $offS)))
        (if (f64.lt (local.get $anchorS) (f64.const 0.0))
          (then
            (local.set $anchorS (f64.add (local.get $anchorS) (local.get $C)))
            (if (f64.eq (local.get $anchorS) (local.get $C))
              (then (local.set $anchorS (f64.const 0.0)))))
          (else
            (if (f64.ge (local.get $anchorS) (local.get $C))
              (then (local.set $anchorS (f64.sub (local.get $anchorS) (local.get $C)))))))

        (if (i32.eqz (call $isInOneillWindow (local.get $anchorS) (local.get $C) (local.get $bandPairs) (local.get $margin)))
          (then
            (local.set $roleRoll (call $u01 (local.get $h3)))
            (if (f64.lt (local.get $roleRoll) (f64.const 0.52))
              (then
                (local.set $kind (i32.const 0))
                (local.set $agl
                  (f64.add (f64.const 0.8) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x11)))) (f64.const 9.2))))
                (local.set $driftR
                  (f64.add (f64.const 0.9) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x22)))) (f64.const 2.1))))
                (local.set $freqHz
                  (f64.add (f64.const 0.4) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x33)))) (f64.const 0.7))))
                (local.set $sizeM
                  (f64.add (f64.const 0.13) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x44)))) (f64.const 0.11)))))
              (else
                (if (f64.lt (local.get $roleRoll) (f64.const 0.82))
                  (then
                    (local.set $kind (i32.const 1))
                    (local.set $agl
                      (f64.add (f64.const 1.0) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x55)))) (f64.const 11.0))))
                    (local.set $driftR
                      (f64.add (f64.const 1.4) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x66)))) (f64.const 2.6))))
                    (local.set $freqHz
                      (f64.add (f64.const 2.8) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x77)))) (f64.const 2.4))))
                    (local.set $sizeM
                      (f64.add (f64.const 0.24) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x88)))) (f64.const 0.14)))))
                  (else
                    (local.set $kind (i32.const 2))
                    (local.set $agl
                      (f64.add (f64.const 1.2) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x99)))) (f64.const 14.8))))
                    (local.set $driftR
                      (f64.add (f64.const 1.6) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0xaa)))) (f64.const 3.0))))
                    (local.set $freqHz
                      (f64.add (f64.const 0.25) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0xbb)))) (f64.const 0.45))))
                    (local.set $sizeM
                      (f64.add (f64.const 0.14) (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0xcc)))) (f64.const 0.08))))))))

            (local.set $a8 (i32.shl (local.get $count) (i32.const 3)))
            (local.set $a4 (i32.shl (local.get $count) (i32.const 2)))
            (f64.store offset=4096 (local.get $a8) (local.get $anchorS))
            (f32.store offset=6144 (local.get $a4) (f32.demote_f64 (f64.add (local.get $cellU) (local.get $offU))))
            (f32.store offset=7168 (local.get $a4) (f32.demote_f64 (local.get $groundH)))
            (f32.store offset=8192 (local.get $a4) (f32.demote_f64 (local.get $agl)))
            (f32.store offset=9216 (local.get $a4) (f32.demote_f64 (local.get $driftR)))
            (f32.store offset=10240 (local.get $a4) (f32.demote_f64 (local.get $freqHz)))
            (f32.store offset=11264 (local.get $a4)
              (f32.demote_f64
                (f64.mul
                  (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0xdd))))
                  (f64.const 6.283185307179586))))
            (f32.store offset=12288 (local.get $a4) (f32.demote_f64 (local.get $sizeM)))
            (f32.store offset=13312 (local.get $a4)
              (f32.demote_f64 (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0xee))))))
            (i32.store8 offset=14336 (local.get $count) (local.get $kind))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))))

        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $kLp)))
    (local.get $count))

  ;; Filters cached anchors by active daylight weight and circular distance <= sqrt(maxR2),
  ;; packing 12 f32 floats per visible instance directly into OUT_INSTANCES.
  (func (export "packVisible")
    (param $anchorCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $C f64)
    (param $halfC f64)
    (param $fireflyGain f64)
    (param $dayFloraGain f64)
    (param $maxR2 f64)
    (result i32)

    (local $i i32)
    (local $visible i32)
    (local $kind i32)
    (local $isFirefly i32)
    (local $activeWeight f64)
    (local $a8 i32)
    (local $a4 i32)
    (local $outBase i32)
    (local $aS f64)
    (local $aU f64)
    (local $relS f64)
    (local $relU f64)
    (local $wFire f32)
    (local $wFlora f32)

    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $anchorCount)))
        (local.set $kind (i32.load8_u offset=14336 (local.get $i)))
        (local.set $isFirefly (i32.eqz (local.get $kind)))
        (local.set $activeWeight
          (if (result f64) (local.get $isFirefly)
            (then (local.get $fireflyGain))
            (else (local.get $dayFloraGain))))

        (if (f64.gt (local.get $activeWeight) (f64.const 0.02))
          (then
            (local.set $a8 (i32.shl (local.get $i) (i32.const 3)))
            (local.set $a4 (i32.shl (local.get $i) (i32.const 2)))
            (local.set $aS (f64.load offset=4096 (local.get $a8)))
            (local.set $aU (f64.promote_f32 (f32.load offset=6144 (local.get $a4))))

            ;; Exact wrapDeltaS(wrappedCamS, aS, C) with both arguments in [0, C).
            (local.set $relS (f64.sub (local.get $aS) (local.get $wrappedCamS)))
            (if (f64.lt (local.get $relS) (f64.const 0.0))
              (then
                (local.set $relS (f64.add (local.get $relS) (local.get $C)))
                (if (f64.eq (local.get $relS) (local.get $C))
                  (then (local.set $relS (f64.const 0.0)))))
              (else
                (local.set $relS (f64.add (local.get $relS) (f64.const 0.0)))))
            (if (f64.gt (local.get $relS) (local.get $halfC))
              (then (local.set $relS (f64.sub (local.get $relS) (local.get $C)))))

            (local.set $relU (f64.sub (local.get $aU) (local.get $camU)))
            (if (f64.le
                  (f64.add (f64.mul (local.get $relS) (local.get $relS)) (f64.mul (local.get $relU) (local.get $relU)))
                  (local.get $maxR2))
              (then
                (local.set $outBase (i32.mul (local.get $visible) (i32.const 48)))
                (if (local.get $isFirefly)
                  (then
                    (local.set $wFire (f32.demote_f64 (local.get $activeWeight)))
                    (local.set $wFlora (f32.const 0.0)))
                  (else
                    (local.set $wFire (f32.const 0.0))
                    (local.set $wFlora (f32.demote_f64 (local.get $activeWeight)))))

                (f32.store offset=16384 (local.get $outBase) (f32.demote_f64 (local.get $relS)))
                (f32.store offset=16388 (local.get $outBase) (f32.demote_f64 (local.get $relU)))
                (f32.store offset=16392 (local.get $outBase) (f32.load offset=7168 (local.get $a4)))
                (f32.store offset=16396 (local.get $outBase) (f32.load offset=8192 (local.get $a4)))
                (f32.store offset=16400 (local.get $outBase) (f32.load offset=9216 (local.get $a4)))
                (f32.store offset=16404 (local.get $outBase) (f32.load offset=10240 (local.get $a4)))
                (f32.store offset=16408 (local.get $outBase) (f32.load offset=11264 (local.get $a4)))
                (f32.store offset=16412 (local.get $outBase) (f32.load offset=12288 (local.get $a4)))
                (f32.store offset=16416 (local.get $outBase) (f32.convert_i32_u (local.get $kind)))
                (f32.store offset=16420 (local.get $outBase) (f32.load offset=13312 (local.get $a4)))
                (f32.store offset=16424 (local.get $outBase) (local.get $wFire))
                (f32.store offset=16428 (local.get $outBase) (local.get $wFlora))
                (local.set $visible (i32.add (local.get $visible) (i32.const 1)))))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $visible))
)

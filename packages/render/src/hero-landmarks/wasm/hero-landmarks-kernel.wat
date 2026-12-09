;; Zero-import static-memory WebAssembly kernel for HeroLandmarksPass (`?flags=hero-landmarks`, #736).
;; Memory layout (1 fixed 64 KiB page = 65,536 B, zero imports, no memory.grow):
;;   0x0000 .. 0x005F : STONE_PALETTES (4 * 3 * f64 = 96 B)
;;   0x0060 .. 0x00A7 : BEACON_PALETTES (3 * 3 * f64 = 72 B)
;;   0x0100 .. 0x0123 : Bucket summary [counts[0..2], firsts[0..2], writeOffsets[0..2]] (9 * i32)
;;   0x0200 .. 0x55FF : CAND_BUF (384 * 56 B = 21,504 B):
;;                      +0 ds:f64, +8 du:f64, +16 lTs0:f64, +24 lS:f64,
;;                      +32 worldU:f64, +40 horizSq:f64, +48 cs:i32, +52 cu:i32
;;   0x5600 .. 0x91FF : HEIGHTS_BUF (384 * 40 B = 15,360 B):
;;                      +0 groundH:f64 (NaN = skipped), +8 hN:f64, +16 hS:f64, +24 hE:f64, +32 hW:f64
;;   0x9200 .. 0xC1FF : TEMP_INST_BUF (192 * 64 B = 12,288 B, 16 * f32 per instance)
;;   0xC200 .. 0xF1FF : OUT_INST_BUF (192 * 64 B = 12,288 B, contiguous by archetype 0..2)
;;   0xF200 .. 0xF2BF : TEMP_ARCH_BUF (192 * 1 B = 192 B)
(module
  (memory (export "mem") 1 1)

  (data (i32.const 0)
    "\b8\1e\85\eb\51\b8\ce\3f\29\5c\8f\c2\f5\28\cc\3f\9a\99\99\99\99\99\c9\3f"
    "\7b\14\ae\47\e1\7a\c4\3f\c3\f5\28\5c\8f\c2\c5\3f\52\b8\1e\85\eb\51\c8\3f"
    "\ec\51\b8\1e\85\eb\d1\3f\e1\7a\14\ae\47\e1\ca\3f\7b\14\ae\47\e1\7a\c4\3f"
    "\e1\7a\14\ae\47\e1\ca\3f\71\3d\0a\d7\a3\70\cd\3f\e1\7a\14\ae\47\e1\ca\3f"
  )
  (data (i32.const 96)
    "\00\00\00\00\00\00\f0\3f\0a\d7\a3\70\3d\0a\e7\3f\a4\70\3d\0a\d7\a3\d0\3f"
    "\ec\51\b8\1e\85\eb\d1\3f\29\5c\8f\c2\f5\28\ec\3f\14\ae\47\e1\7a\14\ee\3f"
    "\b8\1e\85\eb\51\b8\ee\3f\ec\51\b8\1e\85\eb\e1\3f\29\5c\8f\c2\f5\28\cc\3f"
  )

  (func $toI32 (param $x f64) (result i32)
    (local $t f64)
    (local $r f64)
    (local.set $t (f64.trunc (local.get $x)))
    (if (i32.and (f64.ge (local.get $t) (f64.const -2147483648))
                 (f64.le (local.get $t) (f64.const 2147483647)))
      (then (return (i32.trunc_f64_s (local.get $t))))
    )
    (local.set $r
      (f64.sub
        (local.get $t)
        (f64.mul
          (f64.floor (f64.div (local.get $t) (f64.const 4294967296)))
          (f64.const 4294967296))))
    (if (f64.ge (local.get $r) (f64.const 2147483648))
      (then (local.set $r (f64.sub (local.get $r) (f64.const 4294967296))))
    )
    (i32.trunc_f64_s (local.get $r))
  )

  (func $roundPos (param $x f64) (result f64)
    (local $f f64)
    (local.set $f (f64.floor (local.get $x)))
    (if (result f64) (f64.ge (f64.sub (local.get $x) (local.get $f)) (f64.const 0.5))
      (then (f64.add (local.get $f) (f64.const 1)))
      (else (local.get $f))
    )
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

  (func $detDeltaAlong (param $ats0 f64) (param $as f64) (param $bts0 f64) (param $bs f64) (param $C f64) (result f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $dt f64)
    (local $d f64)
    (local $halfC f64)
    (local.set $tiles (f64.div (local.get $C) (f64.const 64)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (call $detRem (f64.sub (local.get $bts0) (local.get $ats0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $detRem
        (f64.add (f64.mul (local.get $dt) (f64.const 64)) (f64.sub (local.get $bs) (local.get $as)))
        (local.get $C)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (local.get $d)
  )

  (func $hashU32 (param $x i32) (result i32)
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashCell (param $seed i32) (param $cs i32) (param $cu i32) (param $salt i32) (result i32)
    (call $hashU32
      (i32.xor
        (i32.xor (local.get $seed) (i32.mul (local.get $cs) (i32.const 0x9e3779b1)))
        (i32.xor
          (i32.mul (local.get $cu) (i32.const 0x85ebca77))
          (i32.mul (local.get $salt) (i32.const 0xc2b2ae3d)))))
  )

  (func $hashToUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.9604644775390625e-8))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $edge1) (local.get $edge0))
      (then
        (return
          (select (f64.const 1) (f64.const 0) (f64.ge (local.get $x) (local.get $edge1)))))
    )
    (local.set $t
      (f64.max
        (f64.const 0)
        (f64.min
          (f64.const 1)
          (f64.div
            (f64.sub (local.get $x) (local.get $edge0))
            (f64.sub (local.get $edge1) (local.get $edge0))))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  ;; Phase 1: Enumerates candidate cells, performs deterministic hash spawn filter,
  ;; position jitter, range cull, and view-cone cull. Returns candidate count, or -1 if > candCap.
  (func (export "collectHeroCandidates")
    (param $C f64)
    (param $W f64)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camAbsS f64)
    (param $maxDist f64)
    (param $fwdS f64)
    (param $fwdU f64)
    (param $coneCos f64)
    (param $seedU32 i32)
    (param $candCap i32)
    (result i32)
    (local $cellsAround f64)
    (local $actualCellS f64)
    (local $halfSafeW f64)
    (local $maxDistSq f64)
    (local $camCellS f64)
    (local $camCellU f64)
    (local $radiusS i32)
    (local $radiusU i32)
    (local $skipLastDs i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $cuF f64)
    (local $csF f64)
    (local $csI i32)
    (local $cuI i32)
    (local $jx f64)
    (local $jy f64)
    (local $worldS f64)
    (local $worldU f64)
    (local $lTs0 f64)
    (local $lS f64)
    (local $ds f64)
    (local $du f64)
    (local $horizSq f64)
    (local $candCount i32)
    (local $base i32)

    (local.set $cellsAround
      (f64.max (f64.const 1) (call $roundPos (f64.div (local.get $C) (f64.const 768)))))
    (local.set $actualCellS (f64.div (local.get $C) (local.get $cellsAround)))
    (local.set $halfSafeW (f64.mul (local.get $W) (f64.const 0.44)))
    (local.set $maxDistSq (f64.mul (local.get $maxDist) (local.get $maxDist)))
    (local.set $camCellS (f64.floor (f64.div (local.get $camAbsS) (local.get $actualCellS))))
    (local.set $camCellU (f64.floor (f64.div (local.get $camU) (f64.const 768))))
    (local.set $radiusS
      (i32.trunc_f64_s
        (f64.min
          (f64.floor (f64.mul (local.get $cellsAround) (f64.const 0.5)))
          (f64.add (f64.ceil (f64.div (local.get $maxDist) (local.get $actualCellS))) (f64.const 1)))))
    (local.set $radiusU
      (i32.trunc_f64_s
        (f64.add (f64.ceil (f64.div (local.get $maxDist) (f64.const 768))) (f64.const 1))))
    (local.set $skipLastDs
      (i32.and
        (f64.le (local.get $cellsAround) (f64.convert_i32_s (i32.mul (local.get $radiusS) (i32.const 2))))
        (f64.eq (call $detRem (local.get $cellsAround) (f64.const 2)) (f64.const 0))))

    (local.set $duCell (i32.sub (i32.const 0) (local.get $radiusU)))
    (block $doneU
      (loop $loopU
        (br_if $doneU (i32.gt_s (local.get $duCell) (local.get $radiusU)))
        (local.set $cuF (f64.add (local.get $camCellU) (f64.convert_i32_s (local.get $duCell))))
        (if
          (f64.le
            (f64.abs (f64.mul (f64.add (local.get $cuF) (f64.const 0.5)) (f64.const 768)))
            (f64.add (local.get $halfSafeW) (f64.const 384)))
          (then
            (local.set $cuI (call $toI32 (local.get $cuF)))
            (local.set $dsCell (i32.sub (i32.const 0) (local.get $radiusS)))
            (block $doneS
              (loop $loopS
                (br_if $doneS (i32.gt_s (local.get $dsCell) (local.get $radiusS)))
                (block $contS
                  (br_if $contS
                    (i32.and (local.get $skipLastDs) (i32.eq (local.get $dsCell) (local.get $radiusS))))
                  (local.set $csF
                    (call $detFloorMod
                      (f64.add (local.get $camCellS) (f64.convert_i32_s (local.get $dsCell)))
                      (local.get $cellsAround)))
                  (local.set $csI (call $toI32 (local.get $csF)))
                  (br_if $contS
                    (f64.ge
                      (call $hashToUnit
                        (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 11)))
                      (f64.const 0.24)))
                  (local.set $jx
                    (call $hashToUnit
                      (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 23))))
                  (local.set $jy
                    (call $hashToUnit
                      (call $hashCell (local.get $seedU32) (local.get $csI) (local.get $cuI) (i32.const 37))))
                  (local.set $worldS
                    (call $detFloorMod
                      (f64.mul
                        (f64.add
                          (f64.add (local.get $csF) (f64.const 0.12))
                          (f64.mul (local.get $jx) (f64.const 0.76)))
                        (local.get $actualCellS))
                      (local.get $C)))
                  (local.set $worldU
                    (f64.mul
                      (f64.add
                        (f64.add (local.get $cuF) (f64.const 0.12))
                        (f64.mul (local.get $jy) (f64.const 0.76)))
                      (f64.const 768)))
                  (br_if $contS (f64.gt (f64.abs (local.get $worldU)) (local.get $halfSafeW)))
                  (local.set $lTs0 (f64.floor (f64.div (local.get $worldS) (f64.const 64))))
                  (local.set $lS (f64.sub (local.get $worldS) (f64.mul (local.get $lTs0) (f64.const 64))))
                  (local.set $ds
                    (call $detDeltaAlong
                      (local.get $camTs0) (local.get $camS) (local.get $lTs0) (local.get $lS) (local.get $C)))
                  (local.set $du (f64.sub (local.get $worldU) (local.get $camU)))
                  (local.set $horizSq
                    (f64.add
                      (f64.mul (local.get $ds) (local.get $ds))
                      (f64.mul (local.get $du) (local.get $du))))
                  (br_if $contS (f64.gt (local.get $horizSq) (local.get $maxDistSq)))
                  (if (f64.gt (local.get $horizSq) (f64.const 6400))
                    (then
                      (br_if $contS
                        (f64.lt
                          (f64.div
                            (f64.add
                              (f64.mul (local.get $ds) (local.get $fwdS))
                              (f64.mul (local.get $du) (local.get $fwdU)))
                            (f64.sqrt (local.get $horizSq)))
                          (local.get $coneCos)))))
                  (if (i32.ge_u (local.get $candCount) (local.get $candCap))
                    (then (return (i32.const -1)))
                  )
                  (local.set $base (i32.add (i32.const 0x0200) (i32.mul (local.get $candCount) (i32.const 56))))
                  (f64.store offset=0 (local.get $base) (local.get $ds))
                  (f64.store offset=8 (local.get $base) (local.get $du))
                  (f64.store offset=16 (local.get $base) (local.get $lTs0))
                  (f64.store offset=24 (local.get $base) (local.get $lS))
                  (f64.store offset=32 (local.get $base) (local.get $worldU))
                  (f64.store offset=40 (local.get $base) (local.get $horizSq))
                  (i32.store offset=48 (local.get $base) (local.get $csI))
                  (i32.store offset=52 (local.get $base) (local.get $cuI))
                  (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
                )
                (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                (br $loopS)
              )
            )
          )
        )
        (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
        (br $loopU)
      )
    )
    (local.get $candCount)
  )

  ;; Phase 2: Filters sampled candidates by slope/ridge/distFade, computes hashes & palettes,
  ;; accumulates archetype bucket counts, computes prefix sums, and scatters contiguously to OUT_INST_BUF.
  (func (export "packHeroCandidates")
    (param $candCount i32)
    (param $maxVisible i32)
    (param $camH f64)
    (param $maxDist f64)
    (param $fadeStart f64)
    (param $cylScale f64)
    (param $seedU32 i32)
    (result i32)
    (local $i i32)
    (local $totalCount i32)
    (local $cBase i32)
    (local $hBase i32)
    (local $groundH f64)
    (local $hN f64)
    (local $hS f64)
    (local $hE f64)
    (local $hW f64)
    (local $horizSq f64)
    (local $dh f64)
    (local $dist3dSq f64)
    (local $avgNeighbor f64)
    (local $maxSlope f64)
    (local $distFade f64)
    (local $cs i32)
    (local $cu i32)
    (local $archetype i32)
    (local $colorHash i32)
    (local $toneShift f64)
    (local $stoneOff i32)
    (local $beaconOff i32)
    (local $tBase i32)
    (local $c0 i32)
    (local $c1 i32)
    (local $c2 i32)
    (local $slot i32)
    (local $srcOff i32)
    (local $dstOff i32)

    ;; Zero bucketCounts[0..2]
    (i32.store (i32.const 0x0100) (i32.const 0))
    (i32.store (i32.const 0x0104) (i32.const 0))
    (i32.store (i32.const 0x0108) (i32.const 0))

    (block $doneCand
      (loop $loopCand
        (br_if $doneCand
          (i32.or
            (i32.ge_u (local.get $i) (local.get $candCount))
            (i32.ge_u (local.get $totalCount) (local.get $maxVisible))))
        (block $contCand
          (local.set $hBase (i32.add (i32.const 0x5600) (i32.mul (local.get $i) (i32.const 40))))
          (local.set $groundH (f64.load offset=0 (local.get $hBase)))
          ;; Skip if JS ground check wrote NaN
          (br_if $contCand (f64.ne (local.get $groundH) (local.get $groundH)))

          (local.set $cBase (i32.add (i32.const 0x0200) (i32.mul (local.get $i) (i32.const 56))))
          (local.set $horizSq (f64.load offset=40 (local.get $cBase)))
          (local.set $dh (f64.sub (local.get $groundH) (local.get $camH)))
          (local.set $dist3dSq
            (f64.add (local.get $horizSq) (f64.mul (local.get $dh) (local.get $dh))))

          (local.set $hN (f64.load offset=8 (local.get $hBase)))
          (local.set $hS (f64.load offset=16 (local.get $hBase)))
          (local.set $hE (f64.load offset=24 (local.get $hBase)))
          (local.set $hW (f64.load offset=32 (local.get $hBase)))

          (local.set $avgNeighbor
            (f64.mul
              (f64.const 0.25)
              (f64.add
                (f64.add (local.get $hN) (local.get $hS))
                (f64.add (local.get $hE) (local.get $hW)))))
          (local.set $maxSlope
            (f64.max
              (f64.mul (f64.abs (f64.sub (local.get $hN) (local.get $hS))) (f64.const 0.015625))
              (f64.mul (f64.abs (f64.sub (local.get $hE) (local.get $hW))) (f64.const 0.015625))))
          (br_if $contCand (f64.gt (local.get $maxSlope) (f64.const 0.68)))
          (br_if $contCand
            (i32.eqz
              (i32.or
                (f64.ge (local.get $groundH) (f64.sub (local.get $avgNeighbor) (f64.const 2.5)))
                (f64.le (local.get $groundH) (f64.const 30)))))

          (local.set $distFade
            (f64.sub
              (f64.const 1)
              (call $smoothstep (local.get $fadeStart) (local.get $maxDist) (f64.sqrt (local.get $dist3dSq)))))
          (br_if $contCand (f64.le (local.get $distFade) (f64.const 0.02)))

          (local.set $cs (i32.load offset=48 (local.get $cBase)))
          (local.set $cu (i32.load offset=52 (local.get $cBase)))
          (local.set $archetype
            (i32.rem_u
              (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 53))
              (i32.const 3)))
          (local.set $colorHash
            (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 131)))
          (local.set $stoneOff (i32.mul (i32.and (local.get $colorHash) (i32.const 3)) (i32.const 24)))
          (local.set $beaconOff (i32.add (i32.const 96) (i32.mul (local.get $archetype) (i32.const 24))))
          (local.set $toneShift
            (f64.add
              (f64.const 0.9)
              (f64.mul
                (f64.const 0.2)
                (call $hashToUnit (call $hashU32 (i32.xor (local.get $colorHash) (i32.const 0x517cc1b7)))))))

          (local.set $tBase (i32.add (i32.const 0x9200) (i32.mul (local.get $totalCount) (i32.const 64))))
          ;; posScale: ds, du, groundH, scaleM
          (f32.store offset=0 (local.get $tBase) (f32.demote_f64 (f64.load offset=0 (local.get $cBase))))
          (f32.store offset=4 (local.get $tBase) (f32.demote_f64 (f64.load offset=8 (local.get $cBase))))
          (f32.store offset=8 (local.get $tBase) (f32.demote_f64 (local.get $groundH)))
          (f32.store offset=12 (local.get $tBase)
            (f32.demote_f64
              (f64.mul
                (f64.add
                  (f64.const 0.85)
                  (f64.mul
                    (call $hashToUnit
                      (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 83)))
                    (f64.const 0.55)))
                (local.get $cylScale))))
          ;; orientStyle: yaw, distFade, archetype, seedPhase
          (f32.store offset=16 (local.get $tBase)
            (f32.demote_f64
              (f64.mul
                (f64.mul
                  (call $hashToUnit
                    (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 67)))
                  (f64.const 3.141592653589793))
                (f64.const 2))))
          (f32.store offset=20 (local.get $tBase) (f32.demote_f64 (local.get $distFade)))
          (f32.store offset=24 (local.get $tBase) (f32.convert_i32_u (local.get $archetype)))
          (f32.store offset=28 (local.get $tBase)
            (f32.demote_f64
              (call $hashToUnit
                (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 113)))))
          ;; stoneCol: rgb * toneShift, roughness 0.78
          (f32.store offset=32 (local.get $tBase)
            (f32.demote_f64 (f64.mul (f64.load offset=0 (local.get $stoneOff)) (local.get $toneShift))))
          (f32.store offset=36 (local.get $tBase)
            (f32.demote_f64 (f64.mul (f64.load offset=8 (local.get $stoneOff)) (local.get $toneShift))))
          (f32.store offset=40 (local.get $tBase)
            (f32.demote_f64 (f64.mul (f64.load offset=16 (local.get $stoneOff)) (local.get $toneShift))))
          (f32.store offset=44 (local.get $tBase) (f32.demote_f64 (f64.const 0.78)))
          ;; beaconCol: rgb, heightScale
          (f32.store offset=48 (local.get $tBase) (f32.demote_f64 (f64.load offset=0 (local.get $beaconOff))))
          (f32.store offset=52 (local.get $tBase) (f32.demote_f64 (f64.load offset=8 (local.get $beaconOff))))
          (f32.store offset=56 (local.get $tBase) (f32.demote_f64 (f64.load offset=16 (local.get $beaconOff))))
          (f32.store offset=60 (local.get $tBase)
            (f32.demote_f64
              (f64.mul
                (f64.add
                  (f64.const 0.88)
                  (f64.mul
                    (call $hashToUnit
                      (call $hashCell (local.get $seedU32) (local.get $cs) (local.get $cu) (i32.const 97)))
                    (f64.const 0.44)))
                (local.get $cylScale))))

          (i32.store8 (i32.add (i32.const 0xF200) (local.get $totalCount)) (local.get $archetype))
          (local.set $hBase (i32.add (i32.const 0x0100) (i32.mul (local.get $archetype) (i32.const 4))))
          (i32.store (local.get $hBase) (i32.add (i32.load (local.get $hBase)) (i32.const 1)))
          (local.set $totalCount (i32.add (local.get $totalCount) (i32.const 1)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopCand)
      )
    )

    ;; Prefix sums for bucketFirst[0..2] (0x010C..0x0114) and writeOffsets[0..2] (0x0118..0x0120)
    (local.set $c0 (i32.load (i32.const 0x0100)))
    (local.set $c1 (i32.load (i32.const 0x0104)))
    (local.set $c2 (i32.add (local.get $c0) (local.get $c1)))
    (i32.store (i32.const 0x010C) (i32.const 0))
    (i32.store (i32.const 0x0110) (local.get $c0))
    (i32.store (i32.const 0x0114) (local.get $c2))
    (i32.store (i32.const 0x0118) (i32.const 0))
    (i32.store (i32.const 0x011C) (local.get $c0))
    (i32.store (i32.const 0x0120) (local.get $c2))

    ;; Scatter TEMP_INST_BUF -> OUT_INST_BUF by archetype
    (local.set $i (i32.const 0))
    (block $doneScatter
      (loop $loopScatter
        (br_if $doneScatter (i32.ge_u (local.get $i) (local.get $totalCount)))
        (local.set $archetype (i32.load8_u (i32.add (i32.const 0xF200) (local.get $i))))
        (local.set $hBase (i32.add (i32.const 0x0118) (i32.mul (local.get $archetype) (i32.const 4))))
        (local.set $slot (i32.load (local.get $hBase)))
        (i32.store (local.get $hBase) (i32.add (local.get $slot) (i32.const 1)))
        (local.set $srcOff (i32.add (i32.const 0x9200) (i32.mul (local.get $i) (i32.const 64))))
        (local.set $dstOff (i32.add (i32.const 0xC200) (i32.mul (local.get $slot) (i32.const 64))))
        (i64.store offset=0 (local.get $dstOff) (i64.load offset=0 (local.get $srcOff)))
        (i64.store offset=8 (local.get $dstOff) (i64.load offset=8 (local.get $srcOff)))
        (i64.store offset=16 (local.get $dstOff) (i64.load offset=16 (local.get $srcOff)))
        (i64.store offset=24 (local.get $dstOff) (i64.load offset=24 (local.get $srcOff)))
        (i64.store offset=32 (local.get $dstOff) (i64.load offset=32 (local.get $srcOff)))
        (i64.store offset=40 (local.get $dstOff) (i64.load offset=40 (local.get $srcOff)))
        (i64.store offset=48 (local.get $dstOff) (i64.load offset=48 (local.get $srcOff)))
        (i64.store offset=56 (local.get $dstOff) (i64.load offset=56 (local.get $srcOff)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loopScatter)
      )
    )
    (local.get $totalCount)
  )
)

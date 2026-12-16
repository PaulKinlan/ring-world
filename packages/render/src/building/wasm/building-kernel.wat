;; Synchronously compilable (<= 4,096 B), zero-import fixed-width SIMD WAT/WASM kernel for `@arcward/render`
;; `?flags=building` (#1366):
;;   1. `cull_reset` / `cull_chunk` / `pack_visible` / `pack_building_batch`:
;;      f64x2 SIMD ring-seam wrapping `deltaPosS` & distance culling, prefix-sum `kindId` (0..4)
;;      bucketing, and f32x4 SIMD 64 B GPU instance buffer packing.
;;   2. `mesh_reset` / `mesh_set_base` / `mesh_push_prism`: outward CW procedural part geometry.
(module
  ;; 8 pages = 524,288 B static layout (no memory.grow, -50% vs 16 pages):
  ;;   0..59        : f32[15] DEFAULT_PART_TINTS (5 * 3)
  ;;   64..95       : i32[5]  partCounts (+ pad)
  ;;   96..115      : i32[5]  partOffsets
  ;;   128..147     : i32[5]  partCursors
  ;;   160..171     : i32     vertFloatsCount, idxCount, baseVert
  ;;   176..207     : i32[5]  ghostCounts (+ pad)
  ;;   208..227     : i32[5]  ghostOffsets
  ;;   240..259     : i32[5]  ghostCursors
  ;;   272..275     : i32     visibleCount
  ;;   1024..263167 : aliased (256 KiB):
  ;;     - Pass 1: IN_TS0 (1024), IN_S (33792), IN_U (66560) f64[4096]
  ;;     - Mesh:   MESH_VERTS f32[8192] (1024), MESH_INDICES u16[2048] (33792)
  ;;     - Pass 2: OUT_INST f32[4096 * 16] (1024)
  ;;   263168..472063: persistent input columns (CAP = 4096)
  ;;   472064..521215: B_IDX (472064), B_DS (488448), B_DU (504832) [4096]
  (memory (export "mem") 8 8)

  (data (i32.const 0)
    "\8f\c2\75\3e\0a\d7\23\3e\ec\51\b8\3d" ;; 0: timber-beam [0.24, 0.16, 0.09]
    "\7b\14\ae\3e\0a\d7\a3\3e\e1\7a\94\3e" ;; 1: stone-wall  [0.34, 0.32, 0.29]
    "\ec\51\38\3e\3d\0a\57\3e\00\00\80\3e" ;; 2: roof-slate  [0.18, 0.21, 0.25]
    "\ec\51\b8\3e\5c\8f\c2\3e\3d\0a\d7\3e" ;; 3: alloy-strut [0.36, 0.38, 0.42]
    "\b8\1e\85\3e\8f\c2\75\3e\ae\47\61\3e" ;; 4: beacon      [0.26, 0.24, 0.22]
  )

  (func $is_finite_f64 (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  (func $clamp_f32 (param $x f32) (param $lo f32) (param $hi f32) (result f32)
    (if (i32.eqz (f32.eq (f32.sub (local.get $x) (local.get $x)) (f32.const 0.0)))
      (then (return (local.get $lo)))
    )
    (f32.max (local.get $lo) (f32.min (local.get $hi) (local.get $x)))
  )

  (func $delta_pos_s
    (param $camTs0 f64) (param $camS f64) (param $bTs0 f64) (param $bS f64) (param $circM f64)
    (result f64)
    (local $tiles f64) (local $halfT f64) (local $dt f64) (local $d f64) (local $halfC f64)
    (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
    (local.set $halfT (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (f64.sub (local.get $bTs0) (local.get $camTs0)))
    (local.set $dt (f64.sub (local.get $dt) (f64.mul (f64.trunc (f64.div (local.get $dt) (local.get $tiles))) (local.get $tiles))))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT))) (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))))
    )
    (local.set $d (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $camS))))
    (local.set $d (f64.sub (local.get $d) (f64.mul (f64.trunc (f64.div (local.get $d) (local.get $circM))) (local.get $circM))))
    (local.set $halfC (f64.mul (local.get $circM) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
      (else (if (f64.le (local.get $d) (f64.neg (local.get $halfC))) (then (local.set $d (f64.add (local.get $d) (local.get $circM))))))
    )
    (local.get $d)
  )

  (func $emit_cull
    (param $localIdx i32) (param $globalIdx i32)
    (param $ds f64) (param $du f64) (param $flags i32)
    (local $kId i32) (local $pMode i32) (local $cursorAddr i32) (local $vis i32)
    (local.set $vis (i32.load (i32.const 272)))
    (local.set $kId (i32.load8_u (i32.add (i32.const 459776) (local.get $localIdx))))
    (if (i32.gt_u (local.get $kId) (i32.const 4))
      (then (local.set $kId (i32.const 4)))
    )
    (local.set $pMode
      (if (result i32) (i32.and (local.get $flags) (i32.const 8192))
        (then (i32.load8_u (i32.add (i32.const 467968) (local.get $localIdx))))
        (else (i32.const 0))
      )
    )
    (if (i32.gt_u (local.get $pMode) (i32.const 3))
      (then (local.set $pMode (i32.const 0)))
    )
    (local.set $cursorAddr
      (i32.add
        (select (i32.const 176) (i32.const 64)
          (i32.or (i32.eq (local.get $pMode) (i32.const 1)) (i32.eq (local.get $pMode) (i32.const 2)))
        )
        (i32.shl (local.get $kId) (i32.const 2))
      )
    )
    (i32.store (local.get $cursorAddr) (i32.add (i32.load (local.get $cursorAddr)) (i32.const 1)))
    (i32.store (i32.add (i32.const 472064) (i32.shl (local.get $vis) (i32.const 2))) (local.get $globalIdx))
    (f32.store (i32.add (i32.const 488448) (i32.shl (local.get $vis) (i32.const 2))) (f32.demote_f64 (local.get $ds)))
    (f32.store (i32.add (i32.const 504832) (i32.shl (local.get $vis) (i32.const 2))) (f32.demote_f64 (local.get $du)))
    (i32.store (i32.const 272) (i32.add (local.get $vis) (i32.const 1)))
  )

  (func $cull_reset (export "cull_reset")
    (local $z v128)
    (local.set $z (v128.const i32x4 0 0 0 0))
    (v128.store (i32.const 64) (local.get $z))
    (v128.store (i32.const 80) (local.get $z))
    (v128.store (i32.const 176) (local.get $z))
    (v128.store (i32.const 192) (local.get $z))
    (i32.store (i32.const 272) (i32.const 0))
  )

  (func $cull_chunk (export "cull_chunk")
    (param $baseIdx i32) (param $limit i32) (param $maxCap i32)
    (param $camTs0 f64) (param $camS f64) (param $camU f64) (param $camH f64)
    (param $circM f64) (param $maxDistSq f64) (param $flags i32)
    (result i32)
    (local $i i32) (local $off8 i32) (local $off4 i32) (local $mask i32)
    (local $ds f64) (local $du f64) (local $dh f64) (local $bTs0 f64)
    (local $zeroV v128) (local $circMV v128) (local $tilesV v128)
    (local $halfTV v128) (local $negHalfTV v128) (local $halfCV v128) (local $negHalfCV v128)
    (local $camTs0V v128) (local $camSV v128) (local $camUV v128) (local $camHV v128)
    (local $maxDistSqV v128) (local $s64V v128)
    (local $dtV v128) (local $dV v128) (local $duV v128) (local $dhV v128) (local $dSqV v128) (local $okV v128)

    (if (i32.or (i32.le_s (local.get $limit) (i32.const 0)) (i32.ge_s (i32.load (i32.const 272)) (local.get $maxCap)))
      (then (return (i32.load (i32.const 272))))
    )

    (local.set $zeroV (f64x2.splat (f64.const 0.0)))
    (local.set $s64V (f64x2.splat (f64.const 64.0)))
    (local.set $circMV (f64x2.splat (local.get $circM)))
    (local.set $tilesV (f64x2.div (local.get $circMV) (local.get $s64V)))
    (local.set $halfTV (f64x2.mul (local.get $tilesV) (f64x2.splat (f64.const 0.5))))
    (local.set $negHalfTV (f64x2.neg (local.get $halfTV)))
    (local.set $halfCV (f64x2.mul (local.get $circMV) (f64x2.splat (f64.const 0.5))))
    (local.set $negHalfCV (f64x2.neg (local.get $halfCV)))
    (local.set $camTs0V (f64x2.splat (local.get $camTs0)))
    (local.set $camSV (f64x2.splat (local.get $camS)))
    (local.set $camUV (f64x2.splat (local.get $camU)))
    (local.set $camHV (f64x2.splat (local.get $camH)))
    (local.set $maxDistSqV (f64x2.splat (local.get $maxDistSq)))

    (local.set $i (i32.const 0))
    ;; 2-wide fixed-width f64x2 SIMD culling when >=2 slots remain before maxCap.
    (block $simd_done
      (loop $simd_loop
        (br_if $simd_done
          (i32.or
            (i32.ge_s (i32.add (local.get $i) (i32.const 1)) (local.get $limit))
            (i32.gt_s (i32.add (i32.load (i32.const 272)) (i32.const 2)) (local.get $maxCap))
          )
        )
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $dtV
          (f64x2.sub
            (if (result v128) (i32.and (local.get $flags) (i32.const 1))
              (then (v128.load offset=1024 (local.get $off8)))
              (else (local.get $zeroV))
            )
            (local.get $camTs0V)
          )
        )
        (local.set $dtV (f64x2.sub (local.get $dtV) (f64x2.mul (f64x2.trunc (f64x2.div (local.get $dtV) (local.get $tilesV))) (local.get $tilesV))))
        (local.set $dtV (v128.bitselect (f64x2.sub (local.get $dtV) (local.get $tilesV)) (local.get $dtV) (f64x2.gt (local.get $dtV) (local.get $halfTV))))
        (local.set $dtV (v128.bitselect (f64x2.add (local.get $dtV) (local.get $tilesV)) (local.get $dtV) (f64x2.lt (local.get $dtV) (local.get $negHalfTV))))

        (local.set $dV
          (f64x2.add
            (f64x2.mul (local.get $dtV) (local.get $s64V))
            (f64x2.sub (v128.load offset=33792 (local.get $off8)) (local.get $camSV))
          )
        )
        (local.set $dV (f64x2.sub (local.get $dV) (f64x2.mul (f64x2.trunc (f64x2.div (local.get $dV) (local.get $circMV))) (local.get $circMV))))
        (local.set $dV (v128.bitselect (f64x2.sub (local.get $dV) (local.get $circMV)) (local.get $dV) (f64x2.gt (local.get $dV) (local.get $halfCV))))
        (local.set $dV (v128.bitselect (f64x2.add (local.get $dV) (local.get $circMV)) (local.get $dV) (f64x2.le (local.get $dV) (local.get $negHalfCV))))

        (local.set $duV (f64x2.sub (v128.load offset=66560 (local.get $off8)) (local.get $camUV)))
        (local.set $dhV (f64x2.sub (f64x2.promote_low_f32x4 (v128.load64_zero offset=263168 (local.get $off4))) (local.get $camHV)))
        (local.set $dSqV
          (f64x2.add
            (f64x2.mul (local.get $dV) (local.get $dV))
            (f64x2.add (f64x2.mul (local.get $duV) (local.get $duV)) (f64x2.mul (local.get $dhV) (local.get $dhV)))
          )
        )
        (local.set $okV
          (v128.and
            (v128.and
              (f64x2.eq (f64x2.sub (local.get $dV) (local.get $dV)) (local.get $zeroV))
              (f64x2.eq (f64x2.sub (local.get $duV) (local.get $duV)) (local.get $zeroV))
            )
            (v128.and
              (f64x2.eq (f64x2.sub (local.get $dhV) (local.get $dhV)) (local.get $zeroV))
              (f64x2.le (local.get $dSqV) (local.get $maxDistSqV))
            )
          )
        )
        (local.set $mask (i64x2.bitmask (local.get $okV)))
        (if (i32.and (local.get $mask) (i32.const 1))
          (then
            (call $emit_cull
              (local.get $i)
              (i32.add (local.get $baseIdx) (local.get $i))
              (f64x2.extract_lane 0 (local.get $dV))
              (f64x2.extract_lane 0 (local.get $duV))
              (local.get $flags)
            )
          )
        )
        (if (i32.and (local.get $mask) (i32.const 2))
          (then
            (call $emit_cull
              (i32.add (local.get $i) (i32.const 1))
              (i32.add (local.get $baseIdx) (i32.add (local.get $i) (i32.const 1)))
              (f64x2.extract_lane 1 (local.get $dV))
              (f64x2.extract_lane 1 (local.get $duV))
              (local.get $flags)
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $simd_loop)
      )
    )

    ;; Scalar tail for odd item or exact final maxCap boundary.
    (block $tail_done
      (loop $tail_loop
        (br_if $tail_done
          (i32.or
            (i32.ge_s (local.get $i) (local.get $limit))
            (i32.ge_s (i32.load (i32.const 272)) (local.get $maxCap))
          )
        )
        (local.set $bTs0
          (if (result f64) (i32.and (local.get $flags) (i32.const 1))
            (then (f64.load (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3)))))
            (else (f64.const 0.0))
          )
        )
        (local.set $ds
          (call $delta_pos_s
            (local.get $camTs0)
            (local.get $camS)
            (local.get $bTs0)
            (f64.load (i32.add (i32.const 33792) (i32.shl (local.get $i) (i32.const 3))))
            (local.get $circM)
          )
        )
        (local.set $du (f64.sub (f64.load (i32.add (i32.const 66560) (i32.shl (local.get $i) (i32.const 3)))) (local.get $camU)))
        (local.set $dh (f64.sub (f64.promote_f32 (f32.load (i32.add (i32.const 263168) (i32.shl (local.get $i) (i32.const 2))))) (local.get $camH)))
        (if
          (i32.and
            (i32.and (call $is_finite_f64 (local.get $ds)) (call $is_finite_f64 (local.get $du)))
            (call $is_finite_f64 (local.get $dh))
          )
          (then
            (if
              (f64.le
                (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.add (f64.mul (local.get $du) (local.get $du)) (f64.mul (local.get $dh) (local.get $dh))))
                (local.get $maxDistSq)
              )
              (then (call $emit_cull (local.get $i) (i32.add (local.get $baseIdx) (local.get $i)) (local.get $ds) (local.get $du) (local.get $flags)))
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tail_loop)
      )
    )
    (i32.load (i32.const 272))
  )

  (func $pack_visible (export "pack_visible")
    (param $flags i32) (param $provR f32) (param $provG f32) (param $provB f32)
    (result i32)
    (local $visible i32) (local $running i32) (local $p i32) (local $i i32)
    (local $src i32) (local $src4 i32) (local $kId i32) (local $pMode i32)
    (local $isGhost i32) (local $cursorAddr i32) (local $slot i32) (local $base i32) (local $tintBase i32)
    (local $yaw f32) (local $pitch f32) (local $uScale f32) (local $sx f32) (local $sy f32) (local $sz f32)
    (local $seedNorm f32) (local $jitter f32) (local $sheltered f32) (local $weather f32)
    (local $zeroV v128) (local $provV v128) (local $scaleLoV v128) (local $scaleHiV v128)
    (local $pbrLoV v128) (local $pbrHiV v128) (local $scaleVec v128) (local $rgbVec v128)
    (local $hasProv i32) (local $gathered i32)

    (local.set $visible (i32.load (i32.const 272)))
    (if (i32.eqz (local.get $visible)) (then (return (i32.const 0))))

    ;; Prefix sums: solid offsets/cursors then ghost offsets/cursors
    (local.set $running (i32.const 0))
    (local.set $p (i32.const 0))
    (loop $pfx
      (i32.store (i32.add (i32.const 96) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (i32.store (i32.add (i32.const 128) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (local.set $running (i32.add (local.get $running) (i32.load (i32.add (i32.const 64) (i32.shl (local.get $p) (i32.const 2))))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $pfx (i32.lt_s (local.get $p) (i32.const 5)))
    )
    (local.set $p (i32.const 0))
    (loop $gpfx
      (i32.store (i32.add (i32.const 208) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (i32.store (i32.add (i32.const 240) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (local.set $running (i32.add (local.get $running) (i32.load (i32.add (i32.const 176) (i32.shl (local.get $p) (i32.const 2))))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $gpfx (i32.lt_s (local.get $p) (i32.const 5)))
    )

    (local.set $hasProv (i32.and (local.get $flags) (i32.const 4096)))
    (local.set $gathered (i32.and (local.get $flags) (i32.const 16384)))
    (local.set $zeroV (f32x4.splat (f32.const 0.0)))
    (local.set $scaleLoV (f32x4.splat (f32.const 0.2)))
    (local.set $scaleHiV (f32x4.splat (f32.const 6.0)))
    (local.set $pbrLoV (f32x4.splat (f32.const 0.02)))
    (local.set $pbrHiV (f32x4.splat (f32.const 0.65)))
    (local.set $provV
      (f32x4.replace_lane 2
        (f32x4.replace_lane 1 (f32x4.splat (local.get $provR)) (local.get $provG))
        (local.get $provB)
      )
    )

    ;; Pass 2: scatter sorted 64 B GPU instances using f32x4 SIMD packing.
    (local.set $i (i32.const 0))
    (loop $pass2
      (local.set $src
        (if (result i32) (local.get $gathered)
          (then (local.get $i))
          (else (i32.load (i32.add (i32.const 472064) (i32.shl (local.get $i) (i32.const 2)))))
        )
      )
      (local.set $src4 (i32.shl (local.get $src) (i32.const 2)))
      (local.set $kId (i32.load8_u (i32.add (i32.const 459776) (local.get $src))))
      (if (i32.gt_u (local.get $kId) (i32.const 4)) (then (local.set $kId (i32.const 4))))
      (local.set $pMode
        (if (result i32) (i32.and (local.get $flags) (i32.const 8192))
          (then (i32.load8_u (i32.add (i32.const 467968) (local.get $src))))
          (else (i32.const 0))
        )
      )
      (if (i32.gt_u (local.get $pMode) (i32.const 3)) (then (local.set $pMode (i32.const 0))))
      (local.set $isGhost (i32.or (i32.eq (local.get $pMode) (i32.const 1)) (i32.eq (local.get $pMode) (i32.const 2))))
      (local.set $cursorAddr (i32.add (select (i32.const 240) (i32.const 128) (local.get $isGhost)) (i32.shl (local.get $kId) (i32.const 2))))
      (local.set $slot (i32.load (local.get $cursorAddr)))
      (i32.store (local.get $cursorAddr) (i32.add (local.get $slot) (i32.const 1)))
      (local.set $base (i32.add (i32.const 1024) (i32.shl (local.get $slot) (i32.const 6))))

      ;; posBase: ds, du, absH, yawRad
      (f32.store offset=0 (local.get $base) (f32.load (i32.add (i32.const 488448) (i32.shl (local.get $i) (i32.const 2)))))
      (f32.store offset=4 (local.get $base) (f32.load (i32.add (i32.const 504832) (i32.shl (local.get $i) (i32.const 2)))))
      (f32.store offset=8 (local.get $base) (f32.load offset=263168 (local.get $src4)))
      (local.set $yaw (f32.load offset=279552 (local.get $src4)))
      (f32.store offset=12 (local.get $base)
        (select (local.get $yaw) (f32.const 0.0) (f32.eq (f32.sub (local.get $yaw) (local.get $yaw)) (f32.const 0.0)))
      )

      ;; scaleMeta: [sx, sy, sz, pitch] clamped in f32x4 + stored via v128.store
      (local.set $uScale
        (if (result f32) (i32.and (local.get $flags) (i32.const 2))
          (then (call $clamp_f32 (f32.load offset=361472 (local.get $src4)) (f32.const 0.25) (f32.const 4.0)))
          (else (f32.const 1.0))
        )
      )
      (local.set $sx (if (result f32) (i32.and (local.get $flags) (i32.const 4)) (then (f32.load offset=312320 (local.get $src4))) (else (local.get $uScale))))
      (local.set $sy (if (result f32) (i32.and (local.get $flags) (i32.const 8)) (then (f32.load offset=328704 (local.get $src4))) (else (local.get $uScale))))
      (local.set $sz (if (result f32) (i32.and (local.get $flags) (i32.const 16)) (then (f32.load offset=345088 (local.get $src4))) (else (local.get $uScale))))
      (local.set $scaleVec
        (f32x4.replace_lane 2
          (f32x4.replace_lane 1 (f32x4.splat (local.get $sx)) (local.get $sy))
          (local.get $sz)
        )
      )
      (local.set $scaleVec
        (v128.bitselect
          (f32x4.max (local.get $scaleLoV) (f32x4.min (local.get $scaleHiV) (local.get $scaleVec)))
          (local.get $scaleLoV)
          (f32x4.eq (f32x4.sub (local.get $scaleVec) (local.get $scaleVec)) (local.get $zeroV))
        )
      )
      (local.set $pitch
        (if (result f32) (i32.and (local.get $flags) (i32.const 32))
          (then
            (local.set $pitch (f32.load offset=295936 (local.get $src4)))
            (select (local.get $pitch) (f32.const 0.0) (f32.eq (f32.sub (local.get $pitch) (local.get $pitch)) (f32.const 0.0)))
          )
          (else (f32.const 0.0))
        )
      )
      (v128.store offset=16 (local.get $base) (f32x4.replace_lane 3 (local.get $scaleVec) (local.get $pitch)))

      ;; seed & jitter (exact f64 precision on (u8/255)*2-1 matching TS)
      (local.set $seedNorm
        (if (result f32) (i32.and (local.get $flags) (i32.const 256))
          (then
            (f32.demote_f64
              (f64.sub
                (f64.mul
                  (f64.div
                    (f64.convert_i32_u (i32.and (i32.load offset=443392 (local.get $src4)) (i32.const 255)))
                    (f64.const 255.0)
                  )
                  (f64.const 2.0)
                )
                (f64.const 1.0)
              )
            )
          )
          (else (f32.const 0.0))
        )
      )
      (local.set $jitter (f32.add (f32.const 1.0) (f32.mul (local.get $seedNorm) (f32.const 0.08))))

      ;; tintSheltered: [r, g, b, sheltered] scaled & clamped in f32x4 + stored via v128.store
      (local.set $tintBase (i32.mul (local.get $kId) (i32.const 12)))
      (local.set $rgbVec
        (if (result v128) (local.get $hasProv)
          (then (local.get $provV))
          (else (v128.load (local.get $tintBase)))
        )
      )
      (if (i32.and (local.get $flags) (i32.const 512))
        (then (local.set $rgbVec (f32x4.replace_lane 0 (local.get $rgbVec) (f32.load offset=377856 (local.get $src4)))))
      )
      (if (i32.and (local.get $flags) (i32.const 1024))
        (then (local.set $rgbVec (f32x4.replace_lane 1 (local.get $rgbVec) (f32.load offset=394240 (local.get $src4)))))
      )
      (if (i32.and (local.get $flags) (i32.const 2048))
        (then (local.set $rgbVec (f32x4.replace_lane 2 (local.get $rgbVec) (f32.load offset=410624 (local.get $src4)))))
      )
      (local.set $rgbVec (f32x4.mul (local.get $rgbVec) (f32x4.splat (local.get $jitter))))
      (local.set $rgbVec
        (v128.bitselect
          (f32x4.max (local.get $pbrLoV) (f32x4.min (local.get $pbrHiV) (local.get $rgbVec)))
          (local.get $pbrLoV)
          (f32x4.eq (f32x4.sub (local.get $rgbVec) (local.get $rgbVec)) (local.get $zeroV))
        )
      )
      (local.set $sheltered
        (select (f32.const 1.0) (f32.const 0.0)
          (i32.and
            (i32.ne (i32.and (local.get $flags) (i32.const 64)) (i32.const 0))
            (i32.ne (i32.load8_u (i32.add (i32.const 463872) (local.get $src))) (i32.const 0))
          )
        )
      )
      (v128.store offset=32 (local.get $base) (f32x4.replace_lane 3 (local.get $rgbVec) (local.get $sheltered)))

      ;; stateMeta: kindId, weathering, seedNorm, pMode
      (f32.store offset=48 (local.get $base) (f32.convert_i32_s (local.get $kId)))
      (local.set $weather
        (if (result f32) (i32.and (local.get $flags) (i32.const 128))
          (then (call $clamp_f32 (f32.load offset=427008 (local.get $src4)) (f32.const 0.0) (f32.const 1.0)))
          (else (f32.const 0.2))
        )
      )
      (f32.store offset=52 (local.get $base) (local.get $weather))
      (f32.store offset=56 (local.get $base) (local.get $seedNorm))
      (f32.store offset=60 (local.get $base) (f32.convert_i32_s (local.get $pMode)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pass2 (i32.lt_s (local.get $i) (local.get $visible)))
    )
    (local.get $visible)
  )

  (func (export "pack_building_batch")
    (param $limit i32) (param $maxCap i32)
    (param $camTs0 f64) (param $camS f64) (param $camU f64) (param $camH f64)
    (param $circM f64) (param $maxDistSq f64) (param $flags i32)
    (param $provR f64) (param $provG f64) (param $provB f64)
    (result i32)
    (call $cull_reset)
    (drop
      (call $cull_chunk
        (i32.const 0) (local.get $limit) (local.get $maxCap)
        (local.get $camTs0) (local.get $camS) (local.get $camU) (local.get $camH)
        (local.get $circM) (local.get $maxDistSq) (local.get $flags)
      )
    )
    (call $pack_visible
      (local.get $flags)
      (f32.demote_f64 (local.get $provR))
      (f32.demote_f64 (local.get $provG))
      (f32.demote_f64 (local.get $provB))
    )
  )

  ;; -------- Procedural building mesh builder (CW outward frontFace) --------
  (func (export "mesh_reset")
    (i32.store (i32.const 160) (i32.const 0))
    (i32.store (i32.const 164) (i32.const 0))
    (i32.store (i32.const 168) (i32.const 0))
  )

  (func (export "mesh_set_base")
    (i32.store (i32.const 168) (i32.div_s (i32.load (i32.const 160)) (i32.const 8)))
  )

  (func $push_vert
    (param $x f32) (param $y f32) (param $z f32) (param $accent f32)
    (param $nx f32) (param $ny f32) (param $nz f32) (param $rough f32)
    (result i32)
    (local $vf i32)
    (local $addr i32)
    (local $len f32)
    (local $inv f32)

    (local.set $len
      (f32.sqrt
        (f32.add
          (f32.mul (local.get $nx) (local.get $nx))
          (f32.add (f32.mul (local.get $ny) (local.get $ny)) (f32.mul (local.get $nz) (local.get $nz)))
        )
      )
    )
    (if (f32.eq (local.get $len) (f32.const 0.0)) (then (local.set $len (f32.const 1.0))))
    (local.set $inv (f32.div (f32.const 1.0) (local.get $len)))

    (local.set $vf (i32.load (i32.const 160)))
    (local.set $addr (i32.add (i32.const 1024) (i32.shl (local.get $vf) (i32.const 2))))
    (f32.store offset=0 (local.get $addr) (local.get $x))
    (f32.store offset=4 (local.get $addr) (local.get $y))
    (f32.store offset=8 (local.get $addr) (local.get $z))
    (f32.store offset=12 (local.get $addr) (local.get $accent))
    (f32.store offset=16 (local.get $addr) (f32.mul (local.get $nx) (local.get $inv)))
    (f32.store offset=20 (local.get $addr) (f32.mul (local.get $ny) (local.get $inv)))
    (f32.store offset=24 (local.get $addr) (f32.mul (local.get $nz) (local.get $inv)))
    (f32.store offset=28 (local.get $addr) (local.get $rough))
    (i32.store (i32.const 160) (i32.add (local.get $vf) (i32.const 8)))
    (i32.sub (i32.div_s (local.get $vf) (i32.const 8)) (i32.load (i32.const 168)))
  )

  (func $push_quad
    (param $x0 f32) (param $y0 f32) (param $z0 f32)
    (param $x1 f32) (param $y1 f32) (param $z1 f32)
    (param $x2 f32) (param $y2 f32) (param $z2 f32)
    (param $x3 f32) (param $y3 f32) (param $z3 f32)
    (param $nx f32) (param $ny f32) (param $nz f32)
    (param $accent f32) (param $rough f32)
    (local $ax f32) (local $ay f32) (local $az f32)
    (local $bx f32) (local $by f32) (local $bz f32)
    (local $dot f32)
    (local $v0 i32) (local $v1 i32) (local $v2 i32) (local $v3 i32)
    (local $ic i32)
    (local $addr i32)

    (local.set $ax (f32.sub (local.get $x1) (local.get $x0)))
    (local.set $ay (f32.sub (local.get $y1) (local.get $y0)))
    (local.set $az (f32.sub (local.get $z1) (local.get $z0)))
    (local.set $bx (f32.sub (local.get $x2) (local.get $x0)))
    (local.set $by (f32.sub (local.get $y2) (local.get $y0)))
    (local.set $bz (f32.sub (local.get $z2) (local.get $z0)))

    ;; The mirrored view projects outward A × B clockwise.
    (local.set $dot
      (f32.add
        (f32.mul (f32.sub (f32.mul (local.get $ay) (local.get $bz)) (f32.mul (local.get $az) (local.get $by))) (local.get $nx))
        (f32.add
          (f32.mul (f32.sub (f32.mul (local.get $az) (local.get $bx)) (f32.mul (local.get $ax) (local.get $bz))) (local.get $ny))
          (f32.mul (f32.sub (f32.mul (local.get $ax) (local.get $by)) (f32.mul (local.get $ay) (local.get $bx))) (local.get $nz))
        )
      )
    )

    (local.set $v0 (call $push_vert (local.get $x0) (local.get $y0) (local.get $z0) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v1 (call $push_vert (local.get $x1) (local.get $y1) (local.get $z1) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v2 (call $push_vert (local.get $x2) (local.get $y2) (local.get $z2) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v3 (call $push_vert (local.get $x3) (local.get $y3) (local.get $z3) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))

    (local.set $ic (i32.load (i32.const 164)))
    (local.set $addr (i32.add (i32.const 33792) (i32.shl (local.get $ic) (i32.const 1))))
    (if (f32.gt (local.get $dot) (f32.const 0.0))
      (then
        (i32.store16 offset=0 (local.get $addr) (local.get $v0))
        (i32.store16 offset=2 (local.get $addr) (local.get $v1))
        (i32.store16 offset=4 (local.get $addr) (local.get $v2))
        (i32.store16 offset=6 (local.get $addr) (local.get $v0))
        (i32.store16 offset=8 (local.get $addr) (local.get $v2))
        (i32.store16 offset=10 (local.get $addr) (local.get $v3))
      )
      (else
        (i32.store16 offset=0 (local.get $addr) (local.get $v0))
        (i32.store16 offset=2 (local.get $addr) (local.get $v3))
        (i32.store16 offset=4 (local.get $addr) (local.get $v2))
        (i32.store16 offset=6 (local.get $addr) (local.get $v0))
        (i32.store16 offset=8 (local.get $addr) (local.get $v2))
        (i32.store16 offset=10 (local.get $addr) (local.get $v1))
      )
    )
    (i32.store (i32.const 164) (i32.add (local.get $ic) (i32.const 6)))
  )

  ;; Side quad (pA, pB, tB, tA) with exact outward normal cross(pB - pA, tA - pA).
  (func $push_side
    (param $ax f32) (param $ay f32) (param $az f32)
    (param $bx f32) (param $by f32) (param $bz f32)
    (param $tbx f32) (param $tby f32) (param $tbz f32)
    (param $tax f32) (param $tay f32) (param $taz f32)
    (param $accent f32) (param $rough f32)
    (local $ux f32) (local $uy f32) (local $uz f32)
    (local $vx f32) (local $vy f32) (local $vz f32)
    (local.set $ux (f32.sub (local.get $bx) (local.get $ax)))
    (local.set $uy (f32.sub (local.get $by) (local.get $ay)))
    (local.set $uz (f32.sub (local.get $bz) (local.get $az)))
    (local.set $vx (f32.sub (local.get $tax) (local.get $ax)))
    (local.set $vy (f32.sub (local.get $tay) (local.get $ay)))
    (local.set $vz (f32.sub (local.get $taz) (local.get $az)))
    (call $push_quad
      (local.get $ax) (local.get $ay) (local.get $az)
      (local.get $bx) (local.get $by) (local.get $bz)
      (local.get $tbx) (local.get $tby) (local.get $tbz)
      (local.get $tax) (local.get $tay) (local.get $taz)
      (f32.sub (f32.mul (local.get $uy) (local.get $vz)) (f32.mul (local.get $uz) (local.get $vy)))
      (f32.sub (f32.mul (local.get $uz) (local.get $vx)) (f32.mul (local.get $ux) (local.get $vz)))
      (f32.sub (f32.mul (local.get $ux) (local.get $vy)) (f32.mul (local.get $uy) (local.get $vx)))
      (local.get $accent) (local.get $rough)
    )
  )

  (func (export "mesh_push_prism")
    (param $cx f32) (param $cy f32) (param $cz f32)
    (param $hx f32) (param $hy f32) (param $hz f32)
    (param $topScaleX f32) (param $topScaleY f32)
    (param $accent f32) (param $rough f32)
    (local $tx f32) (local $ty f32)
    (local $bx0 f32) (local $bx1 f32) (local $by0 f32) (local $by1 f32) (local $bz f32)
    (local $tx0 f32) (local $tx1 f32) (local $ty0 f32) (local $ty1 f32) (local $tz f32)

    (local.set $tx (f32.mul (local.get $hx) (local.get $topScaleX)))
    (local.set $ty (f32.mul (local.get $hy) (local.get $topScaleY)))
    (local.set $bx0 (f32.sub (local.get $cx) (local.get $hx)))
    (local.set $bx1 (f32.add (local.get $cx) (local.get $hx)))
    (local.set $by0 (f32.sub (local.get $cy) (local.get $hy)))
    (local.set $by1 (f32.add (local.get $cy) (local.get $hy)))
    (local.set $bz (f32.sub (local.get $cz) (local.get $hz)))

    (local.set $tx0 (f32.sub (local.get $cx) (local.get $tx)))
    (local.set $tx1 (f32.add (local.get $cx) (local.get $tx)))
    (local.set $ty0 (f32.sub (local.get $cy) (local.get $ty)))
    (local.set $ty1 (f32.add (local.get $cy) (local.get $ty)))
    (local.set $tz (f32.add (local.get $cz) (local.get $hz)))

    ;; Bottom (-Z) & Top (+Z)
    (call $push_quad
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (f32.const 0.0) (f32.const 0.0) (f32.const -1.0)
      (local.get $accent) (local.get $rough)
    )
    (call $push_quad
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (f32.const 0.0) (f32.const 0.0) (f32.const 1.0)
      (local.get $accent) (local.get $rough)
    )

    ;; 4 tapered sides
    (call $push_side
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
  )
)

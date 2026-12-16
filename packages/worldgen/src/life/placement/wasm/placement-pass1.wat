;; Hand-written WebAssembly Pass-1 kernel for deterministic plant placement (`#1087`, `Refs #1039`).
;; Bit-exact with `@arcward/rng` (`hash2`/`hash3`), `@arcward/detmath` (`smoothstep`/`lerp`),
;; `@arcward/noise` (`fbm2` cover/clump), and `density.ts` (`evalActiveProvinceInto`).
;; Scans a species' 64x64 cells with hoisted column hashes (`HX_ACCEPT`, `HX_POS`, `HX_RANK`),
;; filters via exact active-site Voronoi blend + tile-cached 3-octave cover + 2-octave clump,
;; and emits only Pass-1 survivors into linear memory for Pass-2 sorting and terrain checks.
;; Strictly <= 4,096 bytes so `new WebAssembly.Module` compiles synchronously everywhere.
;;
;; Memory layout (4 pages = 262,144 bytes):
;;   0..2047        GX[256] (f64, populated from @arcward/detmath dcos * SQRT2)
;;   2048..4095     GY[256] (f64, populated from @arcward/detmath dsin * SQRT2)
;;   4096..4119     coverStarts[3] (4096..4107), clumpStarts[2] (4112..4119) (i32)
;;   4128..4383     HX_ACCEPT[64] (i32)
;;   4384..4639     HX_POS[64] (i32)
;;   4640..4895     HX_RANK[64] (i32)
;;   4896..4911     HASH_SCRATCH[4] (i32 row prefilter hA scratch)
;;   4928..5167     Cover 3-octave cache: 3 x 80 B (fx, fy, [gx00,gx10], [gx01,gx11], [gy00,gy10], [gy01,gy11])
;;   5248..5567     Clump oct0 4-slot cache: 4 x 80 B
;;   5568..6847     Clump oct1 16-slot cache: 16 x 80 B
;;   6912..7423     Active Voronoi sites: up to 16 x 32 B (sx:f64, sy:f64, provCover:f64, allowed:i32)
;;   7424..7551     Active site distSq scratch: 16 x f64
;;   8192..204799   Survivors: up to 4,096 x 48 B (ds, du, uAccept, preWeight, preCover, cellIdx:u32, rank:u32)

(module
  (memory (export "mem") 4 4)

  ;; ---- xxHash32 helpers (bit-exact with @arcward/rng & @arcward/noise) ----

  (func $hash_seed2 (param $seed i32) (result i32)
    (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8))
  )

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17)
      )
      (i32.const 0x27d4eb2f)
    )
  )

  (func $hash_y (param $h i32) (param $y i32) (result i32)
    (local.set $h
      (i32.mul
        (i32.rotl
          (i32.add (local.get $h) (i32.mul (local.get $y) (i32.const 0xc2b2ae3d)))
          (i32.const 17)
        )
        (i32.const 0x27d4eb2f)
      )
    )
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  ;; 4-wide i32x4 xxHash32 helpers (identical bit-exact arithmetic across 4 lanes).
  (func $hash_lane4 (param $h i32) (param $vVec v128) (result v128)
    (local $t v128)
    (local.set $t
      (i32x4.add (i32x4.splat (local.get $h)) (i32x4.mul (local.get $vVec) (i32x4.splat (i32.const 0xc2b2ae3d))))
    )
    (i32x4.mul
      (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
      (i32x4.splat (i32.const 0x27d4eb2f))
    )
  )

  (func $hash_y4 (param $hVec v128) (param $yVec v128) (result v128)
    (local $t v128)
    (local.set $t
      (i32x4.add (local.get $hVec) (i32x4.mul (local.get $yVec) (i32x4.splat (i32.const 0xc2b2ae3d))))
    )
    (local.set $t
      (i32x4.mul
        (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
        (i32x4.splat (i32.const 0x27d4eb2f))
      )
    )
    (local.set $t (i32x4.mul (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $t (i32x4.mul (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (v128.xor (local.get $t) (i32x4.shr_u (local.get $t) (i32.const 16)))
  )

  (func $fill_oct_starts (param $dst i32) (param $seed i32) (param $count i32)
    (local $i i32) (local $base_h i32)
    (local.set $base_h (call $hash_seed2 (local.get $seed)))
    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (i32.store
            (i32.add (local.get $dst) (i32.shl (local.get $i) (i32.const 2)))
            (call $hash_seed2
              (call $hash_y
                (call $hash_lane (local.get $base_h) (local.get $i))
                (i32.const 0x6f637476)
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
  )

  (func $invalidate_slots (param $ptr i32) (param $count i32)
    (local $i i32)
    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (f64.store offset=0 (local.get $ptr) (f64.const nan))
          (local.set $ptr (i32.add (local.get $ptr) (i32.const 80)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
  )

  (func $wrap_x (param $x f64) (param $px f64) (result f64)
    (local $r f64)
    (if (f64.eq (local.get $px) (f64.const 0.0)) (then (return (local.get $x))))
    (if (i32.and (f64.ge (local.get $x) (f64.const 0.0)) (f64.lt (local.get $x) (local.get $px)))
      (then (return (f64.add (local.get $x) (f64.const 0.0))))
    )
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $px))) (local.get $px))))
    (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $px)))))
    (if (f64.ge (local.get $r) (local.get $px)) (then (local.set $r (f64.sub (local.get $r) (local.get $px)))))
    (f64.add (local.get $r) (f64.const 0.0))
  )

  ;; Evaluate one cached 80-byte lattice gradient slot at `(x, y)` with period `px` using fixed-width SIMD.
  (func $eval_cached_oct
    (param $h0 i32) (param $slot i32) (param $x f64) (param $y f64) (param $px f64)
    (result f64)
    (local $fx f64) (local $fy f64) (local $x1 f64)
    (local $tx f64) (local $ty f64)
    (local $hx0 i32) (local $hx1 i32) (local $fy32 i32) (local $y1_32 i32)
    (local $o00 i32) (local $o10 i32) (local $o01 i32) (local $o11 i32)
    (local $oVec v128) (local $gx0v v128) (local $gx1v v128) (local $gy0v v128) (local $gy1v v128)
    (local $fxyVec v128) (local $tsyVec v128) (local $dCol0 v128) (local $dCol1 v128)
    (local $ab v128) (local $u f64) (local $v f64)

    (local.set $fx (f64.floor (local.get $x)))
    (local.set $fy (f64.floor (local.get $y)))
    (local.set $fxyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $fx)) (local.get $fy)))
    (if (i32.eqz (i64x2.all_true (f64x2.eq (local.get $fxyVec) (v128.load align=8 (local.get $slot)))))
      (then
        (local.set $x1 (f64.add (local.get $fx) (f64.const 1.0)))
        (if (f64.eq (local.get $x1) (local.get $px)) (then (local.set $x1 (f64.const 0.0))))
        (local.set $hx0 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $fx)))))
        (local.set $hx1 (call $hash_lane (local.get $h0) (i32.wrap_i64 (i64.trunc_f64_s (local.get $x1)))))
        (local.set $fy32 (i32.wrap_i64 (i64.trunc_f64_s (local.get $fy))))
        (local.set $y1_32 (i32.wrap_i64 (i64.trunc_f64_s (f64.add (local.get $fy) (f64.const 1.0)))))
        (local.set $oVec
          (i32x4.shl
            (i32x4.shr_u
              (call $hash_y4
                (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $hx0)) (local.get $hx1)) (local.get $hx1))
                (i32x4.replace_lane 3 (i32x4.replace_lane 1 (i32x4.splat (local.get $fy32)) (local.get $y1_32)) (local.get $y1_32))
              )
              (i32.const 24)
            )
            (i32.const 3)
          )
        )
        (local.set $o00 (i32x4.extract_lane 0 (local.get $oVec)))
        (local.set $o01 (i32x4.extract_lane 1 (local.get $oVec)))
        (local.set $o10 (i32x4.extract_lane 2 (local.get $oVec)))
        (local.set $o11 (i32x4.extract_lane 3 (local.get $oVec)))
        (local.set $gx0v (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o00))) (f64.load (local.get $o01))))
        (local.set $gx1v (f64x2.replace_lane 1 (f64x2.splat (f64.load (local.get $o10))) (f64.load (local.get $o11))))
        (local.set $gy0v (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o00))) (f64.load offset=2048 (local.get $o01))))
        (local.set $gy1v (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=2048 (local.get $o10))) (f64.load offset=2048 (local.get $o11))))
        (v128.store offset=0 align=8 (local.get $slot) (local.get $fxyVec))
        (v128.store offset=16 align=8 (local.get $slot) (local.get $gx0v))
        (v128.store offset=32 align=8 (local.get $slot) (local.get $gx1v))
        (v128.store offset=48 align=8 (local.get $slot) (local.get $gy0v))
        (v128.store offset=64 align=8 (local.get $slot) (local.get $gy1v))
      )
      (else
        (local.set $gx0v (v128.load offset=16 align=8 (local.get $slot)))
        (local.set $gx1v (v128.load offset=32 align=8 (local.get $slot)))
        (local.set $gy0v (v128.load offset=48 align=8 (local.get $slot)))
        (local.set $gy1v (v128.load offset=64 align=8 (local.get $slot)))
      )
    )
    (local.set $tx (f64.sub (local.get $x) (local.get $fx)))
    (local.set $ty (f64.sub (local.get $y) (local.get $fy)))
    (local.set $tsyVec (f64x2.replace_lane 1 (f64x2.splat (local.get $ty)) (f64.sub (local.get $ty) (f64.const 1.0))))
    (local.set $dCol0 (f64x2.add (f64x2.mul (local.get $gx0v) (f64x2.splat (local.get $tx))) (f64x2.mul (local.get $gy0v) (local.get $tsyVec))))
    (local.set $dCol1 (f64x2.add (f64x2.mul (local.get $gx1v) (f64x2.splat (f64.sub (local.get $tx) (f64.const 1.0)))) (f64x2.mul (local.get $gy1v) (local.get $tsyVec))))
    (local.set $u (f64.mul (f64.mul (f64.mul (local.get $tx) (local.get $tx)) (local.get $tx))
      (f64.add (f64.mul (local.get $tx) (f64.sub (f64.mul (local.get $tx) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
    (local.set $v (f64.mul (f64.mul (f64.mul (local.get $ty) (local.get $ty)) (local.get $ty))
      (f64.add (f64.mul (local.get $ty) (f64.sub (f64.mul (local.get $ty) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))))
    (local.set $ab
      (f64x2.add
        (local.get $dCol0)
        (f64x2.mul
          (f64x2.splat (local.get $u))
          (f64x2.sub (local.get $dCol1) (local.get $dCol0))
        )
      )
    )
    (f64.add
      (f64x2.extract_lane 0 (local.get $ab))
      (f64.mul (local.get $v) (f64.sub (f64x2.extract_lane 1 (local.get $ab)) (f64x2.extract_lane 0 (local.get $ab))))
    )
  )

  (func $clamp_unit (param $v f64) (result f64)
    (if (f64.lt (local.get $v) (f64.const -1.0)) (then (return (f64.const -1.0))))
    (if (f64.gt (local.get $v) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (local.get $v)
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.lt (local.get $t) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.gt (local.get $t) (f64.const 1.0)) (then (return (f64.const 1.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; ---- Exported entry points ----

  (func (export "set_cover_seed") (param $coverSeed i32)
    (call $fill_oct_starts (i32.const 4096) (local.get $coverSeed) (i32.const 3))
    (call $invalidate_slots (i32.const 4928) (i32.const 3))
  )

  (func (export "set_clump_seed") (param $clumpSeed i32)
    (call $fill_oct_starts (i32.const 4112) (local.get $clumpSeed) (i32.const 2))
    (call $invalidate_slots (i32.const 5248) (i32.const 20))
  )

  ;; Precompute HX_RANK[0..63] 4 columns at a time for hash3(placeSeedEff, baseCellLo + cx, cellU, spIndex).
  (func (export "prepare_tile_rank") (param $placeSeedEff i32) (param $baseCellLo i32)
    (local $rStart i32) (local $cx i32) (local $ramp v128)
    (local.set $rStart (i32.add (i32.add (local.get $placeSeedEff) (i32.const 0x165667b1)) (i32.const 12)))
    (local.set $ramp (v128.const i32x4 0 1 2 3))
    (loop $cols
      (if (i32.lt_u (local.get $cx) (i32.const 64))
        (then
          (v128.store offset=4640 align=4 (i32.shl (local.get $cx) (i32.const 2))
            (call $hash_lane4
              (local.get $rStart)
              (i32x4.add (i32x4.splat (i32.add (local.get $baseCellLo) (local.get $cx))) (local.get $ramp))
            )
          )
          (local.set $cx (i32.add (local.get $cx) (i32.const 4)))
          (br $cols)
        )
      )
    )
  )

  ;; Complete Pass-1 scan & pre-terrain filter for one species on a tile where `singleStyle >= 0`
  ;; (`activeCount == 0`) or `activeExact == true` (`activeCount` in `1..16` loaded at 6912).
  ;; Emits surviving 48-byte records starting at byte 8192 and returns survivor count.
  (func (export "scan_species_pass1")
    (param $spIndex i32) (param $acceptSeed i32) (param $posSeed i32)
    (param $baseCellLo i32) (param $baseCellU i32) (param $cyStart i32) (param $cyEnd i32)
    (param $maxAcceptU32 i32) (param $baseTs0 f64) (param $uTileMin f64)
    (param $invHalfW f64) (param $invTilesAround0 f64) (param $provPeriodS f64)
    (param $coverPx f64) (param $clumpPx f64)
    (param $maxCellProb f64) (param $densityPerM2 f64) (param $maxMatCover f64)
    (param $clump f64) (param $singleProvCover f64) (param $activeCount i32)
    (result i32)
    (local $aStart i32) (local $pStart i32)
    (local $cx i32) (local $cy i32) (local $cellLo i32) (local $cellU i32)
    (local $rowBase i32) (local $hA i32) (local $hP i32) (local $rank i32)
    (local $cx4 i32) (local $k i32) (local $mask i32) (local $cellCx i32)
    (local $ramp v128) (local $cellLoVec v128) (local $maxAcceptVec v128) (local $cellUVec v128) (local $hAVec v128)
    (local $outPtr i32) (local $count i32)
    (local $uAccept f64) (local $ds f64) (local $du f64) (local $u f64) (local $uNorm f64)
    (local $subTileS i32) (local $tilePosS f64) (local $sNorm f64)
    (local $provW f64) (local $provCov f64)
    (local $xP f64) (local $yP f64) (local $i i32) (local $sPtr i32)
    (local $ddx f64) (local $ddy f64) (local $d2 f64) (local $d2Min f64) (local $dMin f64) (local $d2Max f64)
    (local $bestK i32) (local $diff f64) (local $t f64) (local $w f64) (local $sumW f64)
    (local $upperBase f64) (local $xCov f64) (local $yCov f64) (local $covN f64) (local $covF f64)
    (local $xCl f64) (local $yCl f64) (local $clN f64) (local $clRaw f64) (local $clF f64) (local $dLerp f64)
    (local $slot0 i32) (local $slot1 i32)
    (local $preW f64) (local $preC f64)

    (local.set $aStart (call $hash_seed2 (local.get $acceptSeed)))
    (local.set $pStart (call $hash_seed2 (local.get $posSeed)))
    (local.set $ramp (v128.const i32x4 0 1 2 3))
    (local.set $maxAcceptVec (i32x4.splat (local.get $maxAcceptU32)))
    (loop $cols
      (if (i32.lt_u (local.get $cx) (i32.const 64))
        (then
          (local.set $cellLoVec (i32x4.add (i32x4.splat (i32.add (local.get $baseCellLo) (local.get $cx))) (local.get $ramp)))
          (local.set $cx4 (i32.shl (local.get $cx) (i32.const 2)))
          (v128.store offset=4128 align=4 (local.get $cx4) (call $hash_lane4 (local.get $aStart) (local.get $cellLoVec)))
          (v128.store offset=4384 align=4 (local.get $cx4) (call $hash_lane4 (local.get $pStart) (local.get $cellLoVec)))
          (local.set $cx (i32.add (local.get $cx) (i32.const 4)))
          (br $cols)
        )
      )
    )

    (local.set $outPtr (i32.const 8192))
    (local.set $cy (local.get $cyStart))
    (loop $rows
      (if (i32.lt_s (local.get $cy) (local.get $cyEnd))
        (then
          (local.set $cellU (i32.add (local.get $baseCellU) (local.get $cy)))
          (local.set $cellUVec (i32x4.mul (i32x4.splat (local.get $cellU)) (i32x4.splat (i32.const 0xc2b2ae3d))))
          (local.set $rowBase (i32.shl (local.get $cy) (i32.const 6)))
          (local.set $cx (i32.const 0))
          (loop $cells
            (if (i32.lt_u (local.get $cx) (i32.const 64))
              (then
                (local.set $hAVec (i32x4.add (v128.load offset=4128 align=4 (i32.shl (local.get $cx) (i32.const 2))) (local.get $cellUVec)))
                (local.set $hAVec
                  (i32x4.mul
                    (v128.or (i32x4.shl (local.get $hAVec) (i32.const 17)) (i32x4.shr_u (local.get $hAVec) (i32.const 15)))
                    (i32x4.splat (i32.const 0x27d4eb2f))
                  )
                )
                (local.set $hAVec (i32x4.mul (v128.xor (local.get $hAVec) (i32x4.shr_u (local.get $hAVec) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
                (local.set $hAVec (i32x4.mul (v128.xor (local.get $hAVec) (i32x4.shr_u (local.get $hAVec) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
                (local.set $hAVec (v128.xor (local.get $hAVec) (i32x4.shr_u (local.get $hAVec) (i32.const 16))))
                (local.set $mask (i32x4.bitmask (i32x4.le_u (local.get $hAVec) (local.get $maxAcceptVec))))
                (if (local.get $mask)
                  (then
                    (v128.store align=4 (i32.const 4896) (local.get $hAVec))
                    (local.set $k (i32.const 0))
                    (loop $lanes
                      (if (i32.lt_u (local.get $k) (i32.const 4))
                        (then
                          (if (i32.and (i32.shr_u (local.get $mask) (local.get $k)) (i32.const 1))
                            (then
                              (block $next_cell
                                (local.set $cellCx (i32.add (local.get $cx) (local.get $k)))
                                (local.set $hA (i32.load offset=4896 (i32.shl (local.get $k) (i32.const 2))))
                                (local.set $uAccept (f64.mul (f64.convert_i32_u (local.get $hA)) (f64.const 2.3283064365386963e-10)))
                                (local.set $hP
                                  (call $hash_y
                                    (i32.load (i32.add (i32.const 4384) (i32.shl (local.get $cellCx) (i32.const 2))))
                                    (local.get $cellU)
                                  )
                                )
                                ;; Bit-exact Math.fround(cellCx * 4 + (0.25 + (hP & 0xffff) * (1/65536) * 3.5))
                                (local.set $ds
                                  (f64.promote_f32
                                    (f32.demote_f64
                                      (f64.add
                                        (f64.convert_i32_u (i32.shl (local.get $cellCx) (i32.const 2)))
                                        (f64.add
                                          (f64.const 0.25)
                                          (f64.mul
                                            (f64.mul (f64.convert_i32_u (i32.and (local.get $hP) (i32.const 0xffff))) (f64.const 0.0000152587890625))
                                            (f64.const 3.5)
                                          )
                                        )
                                      )
                                    )
                                  )
                                )
                                (local.set $du
                                  (f64.promote_f32
                                    (f32.demote_f64
                                      (f64.add
                                        (f64.convert_i32_u (i32.shl (local.get $cy) (i32.const 2)))
                                        (f64.add
                                          (f64.const 0.25)
                                          (f64.mul
                                            (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $hP) (i32.const 16))) (f64.const 0.0000152587890625))
                                            (f64.const 3.5)
                                          )
                                        )
                                      )
                                    )
                                  )
                                )
                                (local.set $u (f64.add (local.get $uTileMin) (local.get $du)))
                                (local.set $uNorm (f64.mul (local.get $u) (local.get $invHalfW)))
                                (br_if $next_cell (f64.gt (f64.abs (local.get $uNorm)) (f64.const 1.0)))

                                (local.set $subTileS (i32.shr_u (local.get $cellCx) (i32.const 4)))
                  (local.set $tilePosS
                    (f64.add
                      (f64.add (local.get $baseTs0) (f64.convert_i32_u (local.get $subTileS)))
                      (f64.mul
                        (f64.sub (local.get $ds) (f64.convert_i32_u (i32.shl (local.get $subTileS) (i32.const 6))))
                        (f64.const 0.015625)
                      )
                    )
                  )

                  ;; Province weight & cover (exact single-style or active Voronoi blend)
                  (if (i32.eqz (local.get $activeCount))
                    (then
                      (local.set $provW (f64.const 1.0))
                      (local.set $provCov (local.get $singleProvCover))
                    )
                    (else
                      (local.set $sNorm (f64.mul (local.get $tilePosS) (local.get $invTilesAround0)))
                      (if (f64.ge (local.get $sNorm) (f64.const 1.0)) (then (local.set $sNorm (f64.const 0.0))))
                      (local.set $xP (f64.mul (local.get $sNorm) (local.get $provPeriodS)))
                      ;; PROVINCE_U_CELLS * 0.5 = 2.0 (PROVINCE_U_CELLS = 4)
                      (local.set $yP (f64.mul (local.get $uNorm) (f64.const 2.0)))
                      (local.set $d2Min (f64.const inf))
                      (local.set $bestK (i32.const 0))
                      (local.set $i (i32.const 0))
                      (local.set $sPtr (i32.const 6912))
                      (loop $v1
                        (if (i32.lt_u (local.get $i) (local.get $activeCount))
                          (then
                            (local.set $ddx (f64.sub (local.get $xP) (f64.load offset=0 (local.get $sPtr))))
                            (local.set $ddy (f64.sub (local.get $yP) (f64.load offset=8 (local.get $sPtr))))
                            (local.set $d2 (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy))))
                            (f64.store (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3))) (local.get $d2))
                            (if (f64.lt (local.get $d2) (local.get $d2Min))
                              (then
                                (local.set $d2Min (local.get $d2))
                                (local.set $bestK (local.get $i))
                              )
                            )
                            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 32)))
                            (local.set $i (i32.add (local.get $i) (i32.const 1)))
                            (br $v1)
                          )
                        )
                      )
                      (local.set $dMin (f64.sqrt (local.get $d2Min)))
                      ;; PROVINCE_BLEND_WIDTH = 0.18, INV_PROVINCE_BLEND = 1 / 0.18
                      (local.set $d2Max (f64.mul (f64.add (local.get $dMin) (f64.const 0.18)) (f64.add (local.get $dMin) (f64.const 0.18))))
                      (local.set $sumW (f64.const 0.0))
                      (local.set $provW (f64.const 0.0))
                      (local.set $provCov (f64.const 0.0))
                      (local.set $i (i32.const 0))
                      (local.set $sPtr (i32.const 6912))
                      (loop $v2
                        (if (i32.lt_u (local.get $i) (local.get $activeCount))
                          (then
                            (local.set $d2 (f64.load (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3)))))
                            (if (f64.lt (local.get $d2) (local.get $d2Max))
                              (then
                                (local.set $diff
                                  (f64.sub
                                    (if (result f64) (i32.eq (local.get $i) (local.get $bestK))
                                      (then (local.get $dMin))
                                      (else (f64.sqrt (local.get $d2)))
                                    )
                                    (local.get $dMin)
                                  )
                                )
                                (if (f64.lt (local.get $diff) (f64.const 0.18))
                                  (then
                                    (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.div (f64.const 1.0) (f64.const 0.18)))))
                                    (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                                    (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))
                                    ;; Store unnormalised weight in distSq slot for exact post-normalised sum
                                    (f64.store (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3))) (local.get $w))
                                  )
                                  (else
                                    (f64.store (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3))) (f64.const 0.0))
                                  )
                                )
                              )
                              (else
                                (f64.store (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3))) (f64.const 0.0))
                              )
                            )
                            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 32)))
                            (local.set $i (i32.add (local.get $i) (i32.const 1)))
                            (br $v2)
                          )
                        )
                      )
                      (local.set $t (f64.div (f64.const 1.0) (local.get $sumW)))
                      (local.set $i (i32.const 0))
                      (local.set $sPtr (i32.const 6912))
                      (loop $v3
                        (if (i32.lt_u (local.get $i) (local.get $activeCount))
                          (then
                            (local.set $w (f64.load (i32.add (i32.const 7424) (i32.shl (local.get $i) (i32.const 3)))))
                            (if (f64.gt (local.get $w) (f64.const 0.0))
                              (then
                                (local.set $w (f64.mul (local.get $w) (local.get $t)))
                                (local.set $provCov (f64.add (local.get $provCov) (f64.mul (local.get $w) (f64.load offset=16 (local.get $sPtr)))))
                                (if (i32.load offset=24 (local.get $sPtr))
                                  (then (local.set $provW (f64.add (local.get $provW) (local.get $w))))
                                )
                              )
                            )
                            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 32)))
                            (local.set $i (i32.add (local.get $i) (i32.const 1)))
                            (br $v3)
                          )
                        )
                      )
                    )
                  )

                  (br_if $next_cell (i32.or (f64.le (local.get $provW) (f64.const 0.0)) (f64.le (local.get $provCov) (f64.const 0.0))))
                  (local.set $upperBase (f64.mul (f64.mul (local.get $maxCellProb) (local.get $provW)) (local.get $provCov)))
                  (br_if $next_cell (f64.ge (local.get $uAccept) (local.get $upperBase)))

                  ;; 3-octave cached cover noise (INV_COVER_TILES = 1/16, INV_COVER_CELL0_M = 1/1024)
                  (local.set $xCov (f64.mul (local.get $tilePosS) (f64.const 0.0625)))
                  (if (f64.ge (local.get $xCov) (local.get $coverPx)) (then (local.set $xCov (f64.const 0.0))))
                  (local.set $xCov (call $wrap_x (local.get $xCov) (local.get $coverPx)))
                  (local.set $yCov (f64.mul (local.get $u) (f64.const 0.0009765625)))
                  (local.set $covN
                    (call $clamp_unit
                      (f64.div
                        (f64.add
                          (f64.add
                            (call $eval_cached_oct (i32.load (i32.const 4096)) (i32.const 4928) (local.get $xCov) (local.get $yCov) (local.get $coverPx))
                            (f64.mul (f64.const 0.5)
                              (call $eval_cached_oct (i32.load (i32.const 4100)) (i32.const 5008)
                                (f64.mul (local.get $xCov) (f64.const 2.0)) (f64.mul (local.get $yCov) (f64.const 2.0)) (f64.mul (local.get $coverPx) (f64.const 2.0)))
                            )
                          )
                          (f64.mul (f64.const 0.25)
                            (call $eval_cached_oct (i32.load (i32.const 4104)) (i32.const 5088)
                              (f64.mul (local.get $xCov) (f64.const 4.0)) (f64.mul (local.get $yCov) (f64.const 4.0)) (f64.mul (local.get $coverPx) (f64.const 4.0)))
                          )
                        )
                        (f64.const 1.75)
                      )
                    )
                  )
                  (local.set $covF (call $smoothstep (f64.const -0.22) (f64.const 0.28) (local.get $covN)))
                  (br_if $next_cell (f64.le (local.get $covF) (f64.const 0.0)))
                  (br_if $next_cell (f64.ge (local.get $uAccept) (f64.mul (local.get $upperBase) (local.get $covF))))

                  ;; 2-octave cached clump noise (INV_CLUMP_TILES = 0.5, INV_CLUMP_CELL0_M = 1/128)
                  (local.set $clF (f64.const 1.0))
                  (if (f64.gt (local.get $clump) (f64.const 0.0))
                    (then
                      (local.set $xCl (f64.mul (local.get $tilePosS) (f64.const 0.5)))
                      (if (f64.ge (local.get $xCl) (local.get $clumpPx)) (then (local.set $xCl (f64.const 0.0))))
                      (local.set $xCl (call $wrap_x (local.get $xCl) (local.get $clumpPx)))
                      (local.set $yCl (f64.mul (local.get $u) (f64.const 0.0078125)))
                      (local.set $slot0
                        (i32.add (i32.const 5248)
                          (i32.mul
                            (i32.or
                              (i32.and (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $xCl)))) (i32.const 1))
                              (i32.shl (i32.and (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (local.get $yCl)))) (i32.const 1)) (i32.const 1))
                            )
                            (i32.const 80)
                          )
                        )
                      )
                      (local.set $slot1
                        (i32.add (i32.const 5568)
                          (i32.mul
                            (i32.or
                              (i32.and (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (f64.mul (local.get $xCl) (f64.const 2.0))))) (i32.const 3))
                              (i32.shl (i32.and (i32.wrap_i64 (i64.trunc_f64_s (f64.floor (f64.mul (local.get $yCl) (f64.const 2.0))))) (i32.const 3)) (i32.const 2))
                            )
                            (i32.const 80)
                          )
                        )
                      )
                      (local.set $clN
                        (call $clamp_unit
                          (f64.div
                            (f64.add
                              (call $eval_cached_oct (i32.load (i32.const 4112)) (local.get $slot0) (local.get $xCl) (local.get $yCl) (local.get $clumpPx))
                              (f64.mul (f64.const 0.5)
                                (call $eval_cached_oct (i32.load (i32.const 4116)) (local.get $slot1)
                                  (f64.mul (local.get $xCl) (f64.const 2.0)) (f64.mul (local.get $yCl) (f64.const 2.0)) (f64.mul (local.get $clumpPx) (f64.const 2.0)))
                              )
                            )
                            (f64.const 1.5)
                          )
                        )
                      )
                      (local.set $clRaw (f64.mul (call $smoothstep (f64.const -0.35) (f64.const 0.45) (local.get $clN)) (f64.const 2.0)))
                      ;; Exact @arcward/detmath lerp(1.0, clRaw, clump)
                      (local.set $dLerp (f64.sub (local.get $clRaw) (f64.const 1.0)))
                      (local.set $clF
                        (if (result f64) (f64.lt (local.get $clump) (f64.const 0.5))
                          (then (f64.add (f64.const 1.0) (f64.mul (local.get $dLerp) (local.get $clump))))
                          (else (f64.sub (local.get $clRaw) (f64.mul (local.get $dLerp) (f64.sub (f64.const 1.0) (local.get $clump)))))
                        )
                      )
                    )
                  )
                  (br_if $next_cell (f64.le (local.get $clF) (f64.const 0.0)))

                  (local.set $preW (f64.mul (f64.mul (f64.mul (local.get $densityPerM2) (local.get $provW)) (local.get $clF)) (f64.const 16.0)))
                  (local.set $preC (f64.mul (local.get $provCov) (local.get $covF)))
                  (br_if $next_cell
                    (f64.ge (local.get $uAccept)
                      (f64.mul (f64.mul (f64.mul (local.get $preW) (local.get $preC)) (local.get $maxMatCover)) (f64.const 1.2))
                    )
                  )

                  ;; Rank hash3(placeSeedEff, cellLo, cellU, spIndex) reusing HX_RANK[cellCx]
                  (local.set $rank
                    (call $hash_y
                      (call $hash_lane
                        (i32.load (i32.add (i32.const 4640) (i32.shl (local.get $cellCx) (i32.const 2))))
                        (local.get $cellU)
                      )
                      (local.get $spIndex)
                    )
                  )

                  (v128.store offset=0 align=8 (local.get $outPtr) (f64x2.replace_lane 1 (f64x2.splat (local.get $ds)) (local.get $du)))
                  (f64.store offset=16 (local.get $outPtr) (local.get $uAccept))
                  (v128.store offset=24 align=8 (local.get $outPtr) (f64x2.replace_lane 1 (f64x2.splat (local.get $preW)) (local.get $preC)))
                  (i32.store offset=40 (local.get $outPtr) (i32.or (local.get $rowBase) (local.get $cellCx)))
                  (i32.store offset=44 (local.get $outPtr) (local.get $rank))
                  (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 48)))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                              )
                            )
                          )
                          (local.set $k (i32.add (local.get $k) (i32.const 1)))
                          (br $lanes)
                        )
                      )
                    )
                  )
                )
                (local.set $cx (i32.add (local.get $cx) (i32.const 4)))
                (br $cells)
              )
            )
          )
          (local.set $cy (i32.add (local.get $cy) (i32.const 1)))
          (br $rows)
        )
      )
    )
    (local.get $count)
  )
)

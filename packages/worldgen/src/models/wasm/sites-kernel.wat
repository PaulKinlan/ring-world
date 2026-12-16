(module
  ;; Synchronous <= 4,096 B zero-import kernel for @arcward/worldgen model sites
  ;; (settlementBeltAt, clusterChanceAt/Batch, clusterCandidates, tileCandidatesBatch).
  ;;
  ;; Memory layout (1 page = 65,536 bytes):
  ;;     0 ..  8191  outSAbs[1024]     f64
  ;;  8192 .. 16383  outU[1024]        f64
  ;; 16384 .. 24575  outYaw[1024]      f64
  ;; 24576 .. 32767  outScale[1024]    f64
  ;; 32768 .. 36863  outSeed[1024]     u32
  ;; 36864 .. 40959  outKind[1024]     i32 (0=station, 1=ruin, 2=prop)
  ;; 40960 .. 41023  layoutS[8]        f64
  ;; 41024 .. 41087  layoutU[8]        f64
  ;; Batch clusterChance inputs/outputs (BATCH_MAX = 1024):
  ;; 45056 .. 49151  inCS[1024]        i32
  ;; 49152 .. 53247  inCU[1024]        i32
  ;; 53248 .. 61439  outChance[1024]   f64
  (memory (export "mem") 1 1)

  ;; ---- xxHash32 helpers matching @arcward/rng bit-for-bit ----

  (func $hash_lane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const -1028477379))) (i32.const 17))
      (i32.const 668265263))
  )

  (func $avalanche (param $a i32) (result i32)
    (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 15))))
    (local.set $a (i32.mul (local.get $a) (i32.const -2048144777)))
    (local.set $a (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 13))))
    (local.set $a (i32.mul (local.get $a) (i32.const -1028477379)))
    (i32.xor (local.get $a) (i32.shr_u (local.get $a) (i32.const 16)))
  )

  (func $hash2 (param $s i32) (param $x i32) (param $y i32) (result i32)
    (call $avalanche
      (call $hash_lane
        (call $hash_lane (i32.add (i32.add (local.get $s) (i32.const 374761393)) (i32.const 8)) (local.get $x))
        (local.get $y)))
  )

  (func $hash3 (param $s i32) (param $x i32) (param $y i32) (param $z i32) (result i32)
    (call $avalanche
      (call $hash_lane
        (call $hash_lane
          (call $hash_lane (i32.add (i32.add (local.get $s) (i32.const 374761393)) (i32.const 12)) (local.get $x))
          (local.get $y))
        (local.get $z)))
  )

  ;; 4-lane fixed-width SIMD xxHash32 matching $hash3 bit-for-bit across lanes 0..3.
  (func $hash3_x4 (param $s v128) (param $x v128) (param $y v128) (param $z v128) (result v128)
    (local $a v128)
    (local $p3 v128)
    (local $p4 v128)
    (local.set $p3 (i32x4.splat (i32.const -1028477379)))
    (local.set $p4 (i32x4.splat (i32.const 668265263)))
    (local.set $a (i32x4.add (local.get $s) (i32x4.splat (i32.const 374761405))))
    (local.set $a (i32x4.add (local.get $a) (i32x4.mul (local.get $x) (local.get $p3))))
    (local.set $a (i32x4.mul (v128.or (i32x4.shl (local.get $a) (i32.const 17)) (i32x4.shr_u (local.get $a) (i32.const 15))) (local.get $p4)))
    (local.set $a (i32x4.add (local.get $a) (i32x4.mul (local.get $y) (local.get $p3))))
    (local.set $a (i32x4.mul (v128.or (i32x4.shl (local.get $a) (i32.const 17)) (i32x4.shr_u (local.get $a) (i32.const 15))) (local.get $p4)))
    (local.set $a (i32x4.add (local.get $a) (i32x4.mul (local.get $z) (local.get $p3))))
    (local.set $a (i32x4.mul (v128.or (i32x4.shl (local.get $a) (i32.const 17)) (i32x4.shr_u (local.get $a) (i32.const 15))) (local.get $p4)))
    (local.set $a (i32x4.mul (v128.xor (local.get $a) (i32x4.shr_u (local.get $a) (i32.const 15))) (i32x4.splat (i32.const -2048144777))))
    (local.set $a (i32x4.mul (v128.xor (local.get $a) (i32x4.shr_u (local.get $a) (i32.const 13))) (local.get $p3)))
    (v128.xor (local.get $a) (i32x4.shr_u (local.get $a) (i32.const 16)))
  )

  (func $to_unit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 2.3283064365386963e-10))
  )

  ;; ---- Deterministic f64 helpers matching @arcward/detmath ----

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    ;; Match clamp(x, 0, 1): x < 0 ? 0 : x > 1 ? 1 : x (NaN passes through, though inputs here are finite)
    (if (f64.lt (local.get $t) (f64.const 0))
      (then (local.set $t (f64.const 0)))
      (else
        (if (f64.gt (local.get $t) (f64.const 1))
          (then (local.set $t (f64.const 1)))
        )
      )
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  ;; floorMod(a, n) for finite a and n > 0.
  (func $floor_mod_f64 (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $a) (f64.const 0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (f64.add (local.get $a) (f64.const 0))))
    )
    (local.set $r
      (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n))
          (then (return (f64.const 0)))
        )
      )
    )
    (f64.add (local.get $r) (f64.const 0))
  )

  (func $wrap_angle (param $a f64) (result f64)
    (if (i32.and (f64.ge (local.get $a) (f64.const 0)) (f64.lt (local.get $a) (f64.const 6.283185307179586)))
      (then (return (local.get $a)))
    )
    (if (i32.and (f64.ge (local.get $a) (f64.const 6.283185307179586)) (f64.lt (local.get $a) (f64.const 12.566370614359172)))
      (then (return (f64.sub (local.get $a) (f64.const 6.283185307179586))))
    )
    (if (i32.and (f64.lt (local.get $a) (f64.const 0)) (f64.ge (local.get $a) (f64.const -6.283185307179586)))
      (then (return (f64.add (local.get $a) (f64.const 6.283185307179586))))
    )
    (call $floor_mod_f64 (local.get $a) (f64.const 6.283185307179586))
  )

  ;; ---- settlementBeltAt & dominantProvinceCell & clusterChanceAt ----

  (func $settlement_belt_core (param $seed i32) (param $beltCellsAround f64) (param $sAbs f64) (result f64)
    (local $x f64)
    (local $i0 f64)
    (local $t f64)
    (local $a f64)
    (local $b f64)
    (local $v f64)
    (local $beltSeed i32)
    (local.set $beltSeed (i32.xor (local.get $seed) (i32.const 0x6d6f6436)))
    (local.set $x (f64.div (local.get $sAbs) (f64.const 65536)))
    (local.set $i0 (f64.floor (local.get $x)))
    (local.set $t (f64.sub (local.get $x) (local.get $i0)))
    (local.set $a
      (call $to_unit
        (call $hash2 (local.get $beltSeed)
          (i32.trunc_sat_f64_s (call $floor_mod_f64 (local.get $i0) (local.get $beltCellsAround)))
          (i32.const 0))))
    (local.set $b
      (call $to_unit
        (call $hash2 (local.get $beltSeed)
          (i32.trunc_sat_f64_s (call $floor_mod_f64 (f64.add (local.get $i0) (f64.const 1)) (local.get $beltCellsAround)))
          (i32.const 0))))
    (local.set $v
      (f64.add (local.get $a)
        (f64.mul (f64.sub (local.get $b) (local.get $a))
          (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))))))
    (call $smoothstep (f64.const 0.55) (f64.const 0.7) (local.get $v))
  )

  (func (export "settlement_belt_at") (param $seed i32) (param $beltCellsAround f64) (param $sAbs f64) (result f64)
    (call $settlement_belt_core (local.get $seed) (local.get $beltCellsAround) (local.get $sAbs))
  )

  ;; Evaluates the dominant Voronoi cell (cellS, cellU) matching provinceBlendAt bit-for-bit.
  ;; Returns packed i64: (i64(cellS) << 32) | (i64(cellU) & 0xffffffff).
  (func $dominant_province_cell
    (param $pSeed i32) (param $periodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64) (param $invHalfWidthM f64)
    (param $ts0In f64) (param $sIn f64) (param $uIn f64) (result i64)
    (local $nTs0 f64)
    (local $nS f64)
    (local $carry f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $xP f64)
    (local $yP f64)
    (local $ix i32)
    (local $iy i32)
    (local $dy i32)
    (local $dx i32)
    (local $cx i32)
    (local $cy i32)
    (local $wx i32)
    (local $h i32)
    (local $pxy v128)
    (local $cxy v128)
    (local $hxy v128)
    (local $sxy v128)
    (local $ddxy v128)
    (local $sq v128)
    (local $d2 f64)
    (local $d2Min f64)
    (local $bestWx i32)
    (local $bestCy i32)

    (local.set $nTs0 (local.get $ts0In))
    (local.set $nS (local.get $sIn))
    (if (i32.or (f64.lt (local.get $nS) (f64.const 0)) (f64.ge (local.get $nS) (f64.const 64)))
      (then
        (local.set $carry (f64.floor (f64.div (local.get $nS) (f64.const 64))))
        (local.set $nS (f64.sub (local.get $nS) (f64.mul (local.get $carry) (f64.const 64))))
        (if (f64.ge (local.get $nS) (f64.const 64))
          (then
            (local.set $nS (f64.const 0))
            (local.set $carry (f64.add (local.get $carry) (f64.const 1)))
          )
          (else
            (if (i32.or (f64.lt (local.get $nS) (f64.const 0)) (f64.ne (local.get $nS) (local.get $nS)))
              (then (local.set $nS (f64.const 0)))
            )
          )
        )
        (if (i32.or (f64.lt (local.get $nTs0) (f64.const 0)) (f64.ge (local.get $nTs0) (local.get $tilesAround0)))
          (then (local.set $nTs0 (call $floor_mod_f64 (local.get $nTs0) (local.get $tilesAround0))))
        )
        (if (i32.or (f64.lt (local.get $carry) (f64.const 0)) (f64.ge (local.get $carry) (local.get $tilesAround0)))
          (then (local.set $carry (call $floor_mod_f64 (local.get $carry) (local.get $tilesAround0))))
        )
        (local.set $nTs0 (f64.add (local.get $nTs0) (local.get $carry)))
      )
    )
    (if (i32.or (f64.lt (local.get $nTs0) (f64.const 0)) (f64.ge (local.get $nTs0) (local.get $tilesAround0)))
      (then (local.set $nTs0 (call $floor_mod_f64 (local.get $nTs0) (local.get $tilesAround0))))
    )
    (local.set $sNorm
      (f64.mul (f64.add (local.get $nTs0) (f64.mul (local.get $nS) (f64.const 0.015625))) (local.get $invTilesAround0)))
    (if (i32.eqz (i32.and (f64.ge (local.get $sNorm) (f64.const 0)) (f64.lt (local.get $sNorm) (f64.const 1))))
      (then (local.set $sNorm (f64.const 0)))
    )
    (local.set $uNorm (f64.mul (local.get $uIn) (local.get $invHalfWidthM)))
    (local.set $xP (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $periodS))))
    (if (i32.eqz (i32.and (f64.ge (local.get $xP) (f64.const 0)) (f64.lt (local.get $xP) (f64.convert_i32_s (local.get $periodS)))))
      (then (local.set $xP (f64.const 0)))
    )
    (local.set $yP
      (f64.max (f64.const -1e9) (f64.min (f64.const 1e9) (f64.mul (local.get $uNorm) (f64.const 2)))))
    (local.set $ix (i32.trunc_sat_f64_s (f64.floor (local.get $xP))))
    (local.set $iy (i32.trunc_sat_f64_s (f64.floor (local.get $yP))))

    (local.set $pxy (f64x2.replace_lane 1 (f64x2.splat (local.get $xP)) (local.get $yP)))
    (local.set $d2Min (f64.const inf))
    (local.set $bestWx (i32.const 0))
    (local.set $bestCy (i32.const 0))
    (local.set $dy (i32.const -1))
    (loop $loop_dy
      (local.set $cy (i32.add (local.get $iy) (local.get $dy)))
      (local.set $dx (i32.const -1))
      (loop $loop_dx
        (local.set $cx (i32.add (local.get $ix) (local.get $dx)))
        (local.set $wx (local.get $cx))
        (if (i32.lt_s (local.get $wx) (i32.const 0))
          (then (local.set $wx (i32.add (local.get $wx) (local.get $periodS))))
          (else
            (if (i32.ge_s (local.get $wx) (local.get $periodS))
              (then (local.set $wx (i32.sub (local.get $wx) (local.get $periodS))))
            )
          )
        )
        (local.set $h (call $hash2 (local.get $pSeed) (local.get $wx) (local.get $cy)))
        (local.set $cxy
          (f64x2.convert_low_i32x4_s
            (i32x4.replace_lane 1 (i32x4.splat (local.get $cx)) (local.get $cy))))
        (local.set $hxy
          (f64x2.convert_low_i32x4_u
            (i32x4.replace_lane 1
              (i32x4.splat (i32.and (local.get $h) (i32.const 0x3ff)))
              (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 0x3ff)))))
        (local.set $sxy
          (f64x2.add
            (f64x2.add (local.get $cxy) (f64x2.splat (f64.const 0.25)))
            (f64x2.mul (local.get $hxy) (f64x2.splat (f64.const 0.00048828125)))))
        (local.set $ddxy (f64x2.sub (local.get $pxy) (local.get $sxy)))
        (local.set $sq (f64x2.mul (local.get $ddxy) (local.get $ddxy)))
        (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $sq)) (f64x2.extract_lane 1 (local.get $sq))))
        (if (f64.lt (local.get $d2) (local.get $d2Min))
          (then
            (local.set $d2Min (local.get $d2))
            (local.set $bestWx (local.get $wx))
            (local.set $bestCy (local.get $cy))
          )
        )
        (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
        (br_if $loop_dx (i32.le_s (local.get $dx) (i32.const 1)))
      )
      (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
      (br_if $loop_dy (i32.le_s (local.get $dy) (i32.const 1)))
    )
    (i64.or
      (i64.shl (i64.extend_i32_s (local.get $bestWx)) (i64.const 32))
      (i64.and (i64.extend_i32_s (local.get $bestCy)) (i64.const 0xffffffff)))
  )

  (func $cluster_chance_core
    (param $seed i32) (param $cellsAround f64) (param $beltCellsAround f64) (param $invHalfWidthM f64)
    (param $pSeed i32) (param $pPeriodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64)
    (param $clusterChance f64) (param $beltGainRule f64)
    (param $cs i32) (param $cu i32) (result f64)
    (local $wrappedCs f64)
    (local $sMid f64)
    (local $uMid f64)
    (local $uRel f64)
    (local $rim f64)
    (local $belt f64)
    (local $beltGain f64)
    (local $ts0 f64)
    (local $packed i64)
    (local $provGain f64)
    (local $p f64)

    (local.set $wrappedCs (call $floor_mod_f64 (f64.convert_i32_s (local.get $cs)) (local.get $cellsAround)))
    (local.set $sMid (f64.mul (f64.add (local.get $wrappedCs) (f64.const 0.5)) (f64.const 2048)))
    (local.set $uMid (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.const 0.5)) (f64.const 2048)))
    (local.set $uRel (f64.mul (f64.abs (local.get $uMid)) (local.get $invHalfWidthM)))
    (if (i32.eqz (f64.lt (local.get $uRel) (f64.const 1)))
      (then (return (f64.const 0)))
    )
    (local.set $rim (f64.sub (f64.const 1) (call $smoothstep (f64.const 0.75) (f64.const 0.95) (local.get $uRel))))
    (local.set $belt (call $settlement_belt_core (local.get $seed) (local.get $beltCellsAround) (local.get $sMid)))
    (local.set $beltGain (f64.add (f64.const 1) (f64.mul (f64.sub (local.get $beltGainRule) (f64.const 1)) (local.get $belt))))
    (local.set $ts0 (f64.floor (f64.div (local.get $sMid) (f64.const 64))))
    (local.set $packed
      (call $dominant_province_cell
        (local.get $pSeed) (local.get $pPeriodS) (local.get $tilesAround0) (local.get $invTilesAround0) (local.get $invHalfWidthM)
        (local.get $ts0) (f64.sub (local.get $sMid) (f64.mul (local.get $ts0) (f64.const 64))) (local.get $uMid)))
    (local.set $provGain
      (f64.add (f64.const 0.5)
        (call $to_unit
          (call $hash2 (i32.xor (local.get $seed) (i32.const 0x6d6f6437))
            (i32.wrap_i64 (i64.shr_s (local.get $packed) (i64.const 32)))
            (i32.wrap_i64 (local.get $packed))))))
    (local.set $p
      (f64.mul (f64.mul (f64.mul (local.get $clusterChance) (local.get $beltGain)) (local.get $provGain)) (local.get $rim)))
    (if (f64.ne (local.get $p) (local.get $p))
      (then (return (f64.const 0)))
    )
    (f64.min (local.get $p) (f64.const 0.85))
  )

  (func (export "cluster_chance_at")
    (param $seed i32) (param $cellsAround f64) (param $beltCellsAround f64) (param $invHalfWidthM f64)
    (param $pSeed i32) (param $pPeriodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64)
    (param $clusterChance f64) (param $beltGainRule f64)
    (param $cs i32) (param $cu i32) (result f64)
    (call $cluster_chance_core
      (local.get $seed) (local.get $cellsAround) (local.get $beltCellsAround) (local.get $invHalfWidthM)
      (local.get $pSeed) (local.get $pPeriodS) (local.get $tilesAround0) (local.get $invTilesAround0)
      (local.get $clusterChance) (local.get $beltGainRule)
      (local.get $cs) (local.get $cu))
  )

  (func (export "cluster_chance_batch")
    (param $seed i32) (param $cellsAround f64) (param $beltCellsAround f64) (param $invHalfWidthM f64)
    (param $pSeed i32) (param $pPeriodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64)
    (param $clusterChance f64) (param $beltGainRule f64)
    (param $count i32)
    (local $k i32)
    (local $k4 i32)
    (local.set $k (i32.const 0))
    (loop $loop
      (if (i32.lt_s (local.get $k) (local.get $count))
        (then
          (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
          (f64.store offset=53248 (i32.shl (local.get $k) (i32.const 3))
            (call $cluster_chance_core
              (local.get $seed) (local.get $cellsAround) (local.get $beltCellsAround) (local.get $invHalfWidthM)
              (local.get $pSeed) (local.get $pPeriodS) (local.get $tilesAround0) (local.get $invTilesAround0)
              (local.get $clusterChance) (local.get $beltGainRule)
              (i32.load offset=45056 (local.get $k4))
              (i32.load offset=49152 (local.get $k4))))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $loop)
        )
      )
    )
  )

  ;; ---- Cluster layout + spacing rejection + optional bounds filtering ----

  (func $append_cell_candidates
    (param $seed i32) (param $cellsAround f64) (param $beltCellsAround f64) (param $invHalfWidthM f64)
    (param $pSeed i32) (param $pPeriodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64)
    (param $clusterChance f64) (param $beltGainRule f64)
    (param $maxSites i32) (param $stationChance f64)
    (param $cs i32) (param $cu i32)
    (param $filterBounds i32) (param $sMin f64) (param $sMax f64) (param $uMin f64) (param $uMax f64)
    (param $outIdx i32) (result i32)
    (local $hc i32)
    (local $radius f64)
    (local $span f64)
    (local $inset f64)
    (local $cS f64)
    (local $cU f64)
    (local $count i32)
    (local $axisYaw f64)
    (local $anchorStation i32)
    (local $cellS0 f64)
    (local $cellU0 f64)
    (local $layoutSeed i32)
    (local $laid i32)
    (local $i i32)
    (local $a i32)
    (local $b i32)
    (local $a2 i32)
    (local $b2 i32)
    (local $dS f64)
    (local $dU f64)
    (local $vdSU v128)
    (local $vh v128)
    (local $vh2 v128)
    (local $vsVec v128)
    (local $vxVec v128)
    (local $vyVec v128)
    (local $tooClose i32)
    (local $j i32)
    (local $ves v128)
    (local $vsq v128)
    (local $pick f64)
    (local $jitter f64)
    (local $kind i32)
    (local $yaw f64)
    (local $scale f64)
    (local $sAbs f64)
    (local $u f64)
    (local $out8 i32)
    (local $out4 i32)

    (local.set $hc (call $hash2 (i32.xor (local.get $seed) (i32.const 0x6d6f6431)) (local.get $cs) (local.get $cu)))
    (if (f64.ge (call $to_unit (local.get $hc))
          (call $cluster_chance_core
            (local.get $seed) (local.get $cellsAround) (local.get $beltCellsAround) (local.get $invHalfWidthM)
            (local.get $pSeed) (local.get $pPeriodS) (local.get $tilesAround0) (local.get $invTilesAround0)
            (local.get $clusterChance) (local.get $beltGainRule)
            (local.get $cs) (local.get $cu)))
      (then (return (local.get $outIdx)))
    )

    (local.set $layoutSeed (i32.xor (local.get $seed) (i32.const 0x6d6f6432)))
    ;; radius = 80 + 240 * toUnit(h1)
    (local.set $radius
      (f64.add (f64.const 80)
        (f64.mul (f64.const 240) (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 1))))))
    (local.set $inset (f64.add (local.get $radius) (f64.const 16)))
    (local.set $span (f64.sub (f64.const 2048) (f64.mul (f64.const 2) (local.get $inset))))
    (local.set $cS
      (f64.add (local.get $inset)
        (f64.mul (local.get $span) (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 2))))))
    (local.set $cU
      (f64.add (local.get $inset)
        (f64.mul (local.get $span) (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 3))))))
    (local.set $count
      (i32.add (i32.const 1)
        (i32.trunc_sat_f64_s
          (f64.floor
            (f64.mul
              (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 4)))
              (f64.convert_i32_s (local.get $maxSites)))))))
    (local.set $axisYaw
      (f64.mul (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 5))) (f64.const 6.283185307179586)))
    (local.set $anchorStation
      (f64.lt (call $to_unit (call $hash3 (local.get $layoutSeed) (local.get $cs) (local.get $cu) (i32.const 6))) (local.get $stationChance)))
    (local.set $cellS0 (f64.mul (f64.convert_i32_s (local.get $cs)) (f64.const 2048)))
    (local.set $cellU0 (f64.mul (f64.convert_i32_s (local.get $cu)) (f64.const 2048)))

    (local.set $vxVec (i32x4.splat (local.get $cs)))
    (local.set $vyVec (i32x4.splat (local.get $cu)))
    (local.set $vsVec
      (i32x4.replace_lane 3
        (i32x4.replace_lane 2
          (i32x4.replace_lane 1 (i32x4.splat (i32.xor (local.get $seed) (i32.const 0x6d6f6433))) (i32.xor (local.get $seed) (i32.const 0x6d6f6434)))
          (i32.xor (local.get $seed) (i32.const 0x6d6f6433)))
        (i32.xor (local.get $seed) (i32.const 0x6d6f6434))))
    (local.set $laid (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $site_loop
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $vh
            (call $hash3_x4
              (local.get $vsVec)
              (local.get $vxVec)
              (local.get $vyVec)
              (i32x4.add (i32x4.splat (local.get $i)) (v128.const i32x4 0 0 8 8))))
          (local.set $a (i32x4.extract_lane 0 (local.get $vh)))
          (local.set $b (i32x4.extract_lane 1 (local.get $vh)))
          (local.set $a2 (i32x4.extract_lane 2 (local.get $vh)))
          (local.set $b2 (i32x4.extract_lane 3 (local.get $vh)))
          (local.set $dS (f64.const 0))
          (local.set $dU (f64.const 0))
          (local.set $tooClose (i32.const 0))
          (if (i32.gt_s (local.get $i) (i32.const 0))
            (then
              (local.set $vh2 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vh) (local.get $vh)))
              (local.set $vdSU
                (f64x2.mul
                  (f64x2.splat (local.get $radius))
                  (f64x2.sub
                    (f64x2.add
                      (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $vh)) (f64x2.splat (f64.const 2.3283064365386963e-10)))
                      (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $vh2)) (f64x2.splat (f64.const 2.3283064365386963e-10))))
                    (f64x2.splat (f64.const 1)))))
              (local.set $dS (f64x2.extract_lane 0 (local.get $vdSU)))
              (local.set $dU (f64x2.extract_lane 1 (local.get $vdSU)))
              (local.set $j (i32.const 0))
              (block $spacing_done
                (loop $spacing_loop
                  (br_if $spacing_done (i32.ge_s (local.get $j) (local.get $laid)))
                  (local.set $ves
                    (f64x2.sub
                      (local.get $vdSU)
                      (f64x2.replace_lane 1
                        (f64x2.splat (f64.load offset=40960 (i32.shl (local.get $j) (i32.const 3))))
                        (f64.load offset=41024 (i32.shl (local.get $j) (i32.const 3))))))
                  (local.set $vsq (f64x2.mul (local.get $ves) (local.get $ves)))
                  ;; MODEL_SITE_MIN_SPACING_M^2 = 576
                  (if (f64.lt (f64.add (f64x2.extract_lane 0 (local.get $vsq)) (f64x2.extract_lane 1 (local.get $vsq))) (f64.const 576))
                    (then
                      (local.set $tooClose (i32.const 1))
                      (br $spacing_done)
                    )
                  )
                  (local.set $j (i32.add (local.get $j) (i32.const 1)))
                  (br $spacing_loop)
                )
              )
            )
          )
          (if (i32.eqz (local.get $tooClose))
            (then
              (f64.store offset=40960 (i32.shl (local.get $laid) (i32.const 3)) (local.get $dS))
              (f64.store offset=41024 (i32.shl (local.get $laid) (i32.const 3)) (local.get $dU))
              (local.set $laid (i32.add (local.get $laid) (i32.const 1)))

              (local.set $pick (call $to_unit (i32.xor (local.get $a2) (local.get $b))))
              (local.set $jitter (f64.sub (call $to_unit (i32.rotl (local.get $b) (i32.const 16))) (f64.const 0.5)))
              (if (i32.eqz (local.get $i))
                (then
                  (local.set $kind (select (i32.const 0) (i32.const 1) (local.get $anchorStation)))
                  (local.set $yaw (local.get $axisYaw))
                  (local.set $scale
                    (f64.add (f64.const 0.9)
                      (f64.mul (select (f64.const 0.2) (f64.const 0.5) (local.get $anchorStation))
                        (call $to_unit (i32.rotl (local.get $a) (i32.const 16))))))
                )
                (else
                  (if (f64.lt (local.get $pick) (f64.const 0.6))
                    (then
                      (local.set $kind (i32.const 1))
                      (local.set $yaw
                        (call $wrap_angle
                          (f64.add
                            (f64.add (local.get $axisYaw)
                              (f64.mul
                                (f64.floor (f64.mul (call $to_unit (i32.rotl (local.get $b2) (i32.const 16))) (f64.const 4)))
                                (f64.const 1.5707963267948966)))
                            (f64.mul (local.get $jitter) (f64.const 0.16)))))
                      (local.set $scale
                        (f64.add (f64.const 0.8) (f64.mul (f64.const 0.6) (call $to_unit (i32.rotl (local.get $a) (i32.const 16))))))
                    )
                    (else
                      (local.set $kind (i32.const 2))
                      (local.set $yaw
                        (f64.mul (call $to_unit (i32.rotl (local.get $a2) (i32.const 16))) (f64.const 6.283185307179586)))
                      (local.set $scale
                        (f64.add (f64.const 0.7) (f64.mul (f64.const 0.6) (call $to_unit (i32.rotl (local.get $a) (i32.const 16))))))
                    )
                  )
                )
              )
              (local.set $sAbs (f64.add (f64.add (local.get $cellS0) (local.get $cS)) (local.get $dS)))
              (local.set $u (f64.add (f64.add (local.get $cellU0) (local.get $cU)) (local.get $dU)))
              (if
                (i32.and
                  (i32.lt_s (local.get $outIdx) (i32.const 1024))
                  (i32.or
                    (i32.eqz (local.get $filterBounds))
                    (i32.and
                      (i32.and (f64.ge (local.get $sAbs) (local.get $sMin)) (f64.lt (local.get $sAbs) (local.get $sMax)))
                      (i32.and (f64.ge (local.get $u) (local.get $uMin)) (f64.lt (local.get $u) (local.get $uMax))))))
                (then
                  (local.set $out8 (i32.shl (local.get $outIdx) (i32.const 3)))
                  (local.set $out4 (i32.shl (local.get $outIdx) (i32.const 2)))
                  (f64.store offset=0 (local.get $out8) (local.get $sAbs))
                  (f64.store offset=8192 (local.get $out8) (local.get $u))
                  (f64.store offset=16384 (local.get $out8) (local.get $yaw))
                  (f64.store offset=24576 (local.get $out8) (local.get $scale))
                  (i32.store offset=32768 (local.get $out4)
                    (call $hash3 (i32.xor (local.get $seed) (i32.const 0x6d6f6435)) (local.get $cs) (local.get $cu) (local.get $i)))
                  (i32.store offset=36864 (local.get $out4) (local.get $kind))
                  (local.set $outIdx (i32.add (local.get $outIdx) (i32.const 1)))
                )
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $site_loop)
        )
      )
    )
    (local.get $outIdx)
  )

  (func (export "tile_candidates_batch")
    (param $seed i32) (param $cellsAround f64) (param $beltCellsAround f64) (param $invHalfWidthM f64)
    (param $pSeed i32) (param $pPeriodS i32) (param $tilesAround0 f64) (param $invTilesAround0 f64)
    (param $clusterChance f64) (param $beltGainRule f64)
    (param $maxSites i32) (param $stationChance f64)
    (param $cs0 i32) (param $cu0 i32) (param $cellsPerEdge i32)
    (param $sMin f64) (param $sMax f64) (param $uMin f64) (param $uMax f64) (result i32)
    (local $i i32)
    (local $j i32)
    (local $outIdx i32)
    (local.set $outIdx (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $loop_i
      (if (i32.lt_s (local.get $i) (local.get $cellsPerEdge))
        (then
          (local.set $j (i32.const 0))
          (loop $loop_j
            (if (i32.lt_s (local.get $j) (local.get $cellsPerEdge))
              (then
                (local.set $outIdx
                  (call $append_cell_candidates
                    (local.get $seed) (local.get $cellsAround) (local.get $beltCellsAround) (local.get $invHalfWidthM)
                    (local.get $pSeed) (local.get $pPeriodS) (local.get $tilesAround0) (local.get $invTilesAround0)
                    (local.get $clusterChance) (local.get $beltGainRule)
                    (local.get $maxSites) (local.get $stationChance)
                    (i32.add (local.get $cs0) (local.get $i))
                    (i32.add (local.get $cu0) (local.get $j))
                    (i32.const 1) (local.get $sMin) (local.get $sMax) (local.get $uMin) (local.get $uMax)
                    (local.get $outIdx)))
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $loop_j)
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop_i)
        )
      )
    )
    (local.get $outIdx)
  )
)

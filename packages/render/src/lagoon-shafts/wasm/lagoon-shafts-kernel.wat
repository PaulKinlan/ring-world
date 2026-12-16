;; Zero-import <= 4,096 B WAT/WASM placement kernel for @arcward/render `lagoon-shafts`.
;; Fixed 3-page static linear memory (196,608 B), 0 imports, synchronous compilation.
;;
;; Memory map (196,608 B):
;;   0..8191       candAbsS[1024]  (f64)
;;   8192..16383   candAbsU[1024]  (f64)
;;   16384..24575  candHalfW[1024] (f64)
;;   24576..32767  candH[1024]     (f64; JS sampler writes bathymetry depths)
;;   32768..36863  candCellS[1024] (i32)
;;   36864..40959  candCellU[1024] (i32)
;;   40960..49151  candRSpan[1024] (f64)
;;   49152..147455 anchors[1024 * 12 f64] (AoS 96 B/anchor: absS, absU, floorZ, halfWidthM,
;;                   beamDepthM, spreadFactor, rippleFreq, seed01, intensity, phase01, clarityWeight, bandBias)
;;   147456..196607 outF32[1024 * 12 f32] (48 B GPU instance stride)

(module
  (memory (export "mem") 3 3)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $v)
  )

  ;; Matches placement.ts smoothstep(edge0, edge1, x) including edge0 > edge1 behavior.
  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0.0)
        (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  ;; Exact floorMod(a, n) matching @arcward/core coords.ts when |a| is within bounded multiples of n > 0.
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64) (local $k f64)
    (if (f64.eq (local.get $a) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (i32.and (f64.gt (local.get $a) (f64.const 0.0)) (f64.lt (local.get $a) (local.get $n)))
      (then (return (local.get $a))))
    (if (i32.and (f64.gt (local.get $a) (f64.neg (local.get $n))) (f64.lt (local.get $a) (f64.const 0.0)))
      (then
        (local.set $w (f64.add (local.get $a) (local.get $n)))
        (if (f64.ge (local.get $w) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $w))))
    (if (i32.and (f64.ge (local.get $a) (local.get $n)) (f64.lt (local.get $a) (f64.mul (local.get $n) (f64.const 2.0))))
      (then
        (local.set $r (f64.sub (local.get $a) (local.get $n)))
        (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
        (return (local.get $r))))
    (local.set $k (f64.floor (f64.div (local.get $a) (local.get $n))))
    (local.set $r (f64.sub (local.get $a) (f64.mul (local.get $k) (local.get $n))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
        (return (local.get $r))))
    (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  ;; Exact fract(x) in [0, 1) for finite x via 1.0 (exact power-of-2 modulus).
  (func $floor_mod_unit (param $a f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.floor (local.get $a))))
    (if (f64.ge (local.get $r) (f64.const 1.0)) (then (return (f64.const 0.0))))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (local.get $r)
  )

  (func $is_oneill_strip (param $sNorm f64) (param $pairs f64) (result i32)
    (local $f f64) (local $p f64)
    (local.set $f (call $floor_mod_unit (local.get $sNorm)))
    (local.set $p (call $floor_mod_unit (f64.mul (local.get $f) (local.get $pairs))))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $is_in_oneill_window (param $absS f64) (param $circ f64) (param $halfSpanM f64) (param $pairs i32) (result i32)
    (local $pf f64) (local $margin f64) (local $sNorm f64)
    (if (i32.le_s (local.get $pairs) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pf (f64.convert_i32_s (local.get $pairs)))
    (local.set $margin (f64.add (f64.const 0.015) (f64.div (local.get $halfSpanM) (local.get $circ))))
    (local.set $sNorm (f64.div (call $floor_mod (local.get $absS) (local.get $circ)) (local.get $circ)))
    (if (call $is_oneill_strip (local.get $sNorm) (local.get $pf)) (then (return (i32.const 1))))
    (if (call $is_oneill_strip (call $floor_mod_unit (f64.add (local.get $sNorm) (local.get $margin))) (local.get $pf)) (then (return (i32.const 1))))
    (if (call $is_oneill_strip (call $floor_mod_unit (f64.sub (local.get $sNorm) (local.get $margin))) (local.get $pf)) (then (return (i32.const 1))))
    (i32.const 0)
  )

  (func $hash_cell (param $seedLo i32) (param $ix i32) (param $iy i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor (local.get $seedLo) (i32.mul (local.get $ix) (i32.const 374761393)))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (local.get $salt)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.div
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 4294967296.0))
  )

  ;; Vectorized 4-salt Murmur hash in i32x4 returning raw u32x4 hash bits.
  (func $hash_bits4 (param $baseXor i32) (param $salts v128) (result v128)
    (local $h v128)
    (local.set $h (v128.xor (i32x4.splat (local.get $baseXor)) (local.get $salts)))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 1274126177))))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

  (func $try_cell
    (param $dsCell i32) (param $duCell i32)
    (param $seedLo i32) (param $centerCellS f64) (param $centerCellU i32) (param $totalCellsS f64)
    (param $cellSizeM f64) (param $circ f64) (param $halfWidth f64) (param $effectiveSpawn f64) (param $bands i32)
    (param $count i32)
    (result i32)
    (local $cellSf f64) (local $cellS i32) (local $cellU i32) (local $baseXor i32)
    (local $h4 v128) (local $jVec v128)
    (local $jS f64) (local $jU f64) (local $absS f64) (local $absU f64) (local $rSpan f64) (local $halfWidthM f64)
    (local $off8 i32) (local $off4 i32)

    (if (i32.ge_s (local.get $count) (i32.const 1024)) (then (return (local.get $count))))
    (local.set $cellSf (call $floor_mod (f64.add (local.get $centerCellS) (f64.convert_i32_s (local.get $dsCell))) (local.get $totalCellsS)))
    (local.set $cellS (i32.wrap_i64 (i64.trunc_f64_s (local.get $cellSf))))
    (local.set $cellU (i32.add (local.get $centerCellU) (local.get $duCell)))
    (local.set $baseXor
      (i32.xor (i32.xor (local.get $seedLo) (i32.mul (local.get $cellS) (i32.const 374761393))) (i32.mul (local.get $cellU) (i32.const 668265263))))

    (if (f64.gt (call $hash_cell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0x1b47)) (local.get $effectiveSpawn))
      (then (return (local.get $count))))

    (local.set $h4 (call $hash_bits4 (local.get $baseXor) (v128.const i32x4 0x2e89 0x42c3 0x56f1 0)))
    (local.set $jVec (f64x2.div (f64x2.convert_low_i32x4_u (local.get $h4)) (f64x2.splat (f64.const 4294967296.0))))
    (local.set $jS (f64x2.extract_lane 0 (local.get $jVec)))
    (local.set $jU (f64x2.extract_lane 1 (local.get $jVec)))
    (local.set $absS (call $floor_mod (f64.mul (f64.add (f64.add (local.get $cellSf) (f64.const 0.16)) (f64.mul (f64.const 0.68) (local.get $jS))) (local.get $cellSizeM)) (local.get $circ)))
    (local.set $absU (f64.mul (f64.add (f64.add (f64.convert_i32_s (local.get $cellU)) (f64.const 0.16)) (f64.mul (f64.const 0.68) (local.get $jU))) (local.get $cellSizeM)))
    (if (f64.gt (f64.abs (local.get $absU)) (local.get $halfWidth)) (then (return (local.get $count))))

    (local.set $rSpan (f64.div (f64.convert_i32_u (i32x4.extract_lane 2 (local.get $h4))) (f64.const 4294967296.0)))
    (local.set $halfWidthM (f64.add (f64.const 9.0) (f64.mul (local.get $rSpan) (f64.const 13.0))))
    (if (call $is_in_oneill_window (local.get $absS) (local.get $circ) (f64.add (local.get $halfWidthM) (f64.const 12.0)) (local.get $bands))
      (then (return (local.get $count))))

    (local.set $off8 (i32.shl (local.get $count) (i32.const 3)))
    (local.set $off4 (i32.shl (local.get $count) (i32.const 2)))
    (f64.store offset=0 (local.get $off8) (local.get $absS))
    (f64.store offset=8192 (local.get $off8) (local.get $absU))
    (f64.store offset=16384 (local.get $off8) (local.get $halfWidthM))
    (f64.store offset=40960 (local.get $off8) (local.get $rSpan))
    (i32.store offset=32768 (local.get $off4) (local.get $cellS))
    (i32.store offset=36864 (local.get $off4) (local.get $cellU))
    (i32.add (local.get $count) (i32.const 1))
  )

  ;; Export 1: Concentric shell traversal + candidate filtering; returns candidate count (<= 1024).
  (func (export "prepLagoonCells")
    (param $seedLo i32) (param $centerCellS f64) (param $centerCellU i32) (param $totalCellsS f64)
    (param $cellSizeM f64) (param $circ f64) (param $halfWidth f64) (param $gridRadius i32)
    (param $effectiveSpawn f64) (param $bands i32)
    (result i32)
    (local $count i32) (local $shell i32) (local $d i32)

    (local.set $count
      (call $try_cell (i32.const 0) (i32.const 0)
        (local.get $seedLo) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS)
        (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn) (local.get $bands)
        (i32.const 0)))

    (local.set $shell (i32.const 1))
    (block $done_shell
      (loop $shell_loop
        (br_if $done_shell (i32.gt_s (local.get $shell) (local.get $gridRadius)))
        (local.set $d (i32.sub (i32.const 0) (local.get $shell)))
        (block $done_h
          (loop $h_loop
            (br_if $done_h (i32.gt_s (local.get $d) (local.get $shell)))
            (local.set $count
              (call $try_cell (local.get $d) (i32.sub (i32.const 0) (local.get $shell))
                (local.get $seedLo) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS)
                (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn) (local.get $bands)
                (local.get $count)))
            (local.set $count
              (call $try_cell (local.get $d) (local.get $shell)
                (local.get $seedLo) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS)
                (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn) (local.get $bands)
                (local.get $count)))
            (local.set $d (i32.add (local.get $d) (i32.const 1)))
            (br $h_loop)
          )
        )
        (local.set $d (i32.add (i32.sub (i32.const 0) (local.get $shell)) (i32.const 1)))
        (block $done_v
          (loop $v_loop
            (br_if $done_v (i32.ge_s (local.get $d) (local.get $shell)))
            (local.set $count
              (call $try_cell (i32.sub (i32.const 0) (local.get $shell)) (local.get $d)
                (local.get $seedLo) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS)
                (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn) (local.get $bands)
                (local.get $count)))
            (local.set $count
              (call $try_cell (local.get $shell) (local.get $d)
                (local.get $seedLo) (local.get $centerCellS) (local.get $centerCellU) (local.get $totalCellsS)
                (local.get $cellSizeM) (local.get $circ) (local.get $halfWidth) (local.get $effectiveSpawn) (local.get $bands)
                (local.get $count)))
            (local.set $d (i32.add (local.get $d) (i32.const 1)))
            (br $v_loop)
          )
        )
        (local.set $shell (i32.add (local.get $shell) (i32.const 1)))
        (br $shell_loop)
      )
    )
    (local.get $count)
  )

  ;; Export 2: Filters bathymetry depths candH[0..candCount-1] into cached AoS anchors (96 B/anchor at 49152).
  (func (export "evalLagoonAnchors")
    (param $candCount i32) (param $seedLo i32) (param $biomeScale f64)
    (result i32)
    (local $k i32) (local $outCount i32) (local $off8 i32) (local $off4 i32) (local $dst i32)
    (local $h f64) (local $cellS i32) (local $cellU i32) (local $baseXor i32)
    (local $h4 v128) (local $inv2_32 v128) (local $r01 v128) (local $r23 v128)
    (local $rPhase f64) (local $rSeed f64) (local $rBand f64) (local $rSpan f64)
    (local $shallowFade f64) (local $deepFade f64) (local $clarity f64)
    (local $floorZ f64) (local $beamDepthM f64) (local $intensity f64)

    (local.set $inv2_32 (f64x2.splat (f64.const 4294967296.0)))
    (local.set $outCount (i32.const 0))
    (local.set $dst (i32.const 49152))
    (local.set $k (i32.const 0))
    (block $done
      (loop $L
        (br_if $done (i32.ge_s (local.get $k) (local.get $candCount)))
        (local.set $off8 (i32.shl (local.get $k) (i32.const 3)))
        (local.set $h (f64.load offset=24576 (local.get $off8)))
        (if (i32.and
              (i32.and (f64.eq (local.get $h) (local.get $h)) (f64.ne (f64.abs (local.get $h)) (f64.const inf)))
              (i32.and (f64.ge (local.get $h) (f64.const -16.0)) (f64.le (local.get $h) (f64.const -1.2))))
          (then
            (local.set $off4 (i32.shl (local.get $k) (i32.const 2)))
            (local.set $cellS (i32.load offset=32768 (local.get $off4)))
            (local.set $cellU (i32.load offset=36864 (local.get $off4)))
            (local.set $rSpan (f64.load offset=40960 (local.get $off8)))
            (local.set $baseXor
              (i32.xor (i32.xor (local.get $seedLo) (i32.mul (local.get $cellS) (i32.const 374761393))) (i32.mul (local.get $cellU) (i32.const 668265263))))
            (local.set $h4 (call $hash_bits4 (local.get $baseXor) (v128.const i32x4 0x6b2d 0x7f65 0x93a1 0xa7d9)))
            (local.set $r01 (f64x2.div (f64x2.convert_low_i32x4_u (local.get $h4)) (local.get $inv2_32)))
            (local.set $r23
              (f64x2.div
                (f64x2.convert_low_i32x4_u (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $h4) (local.get $h4)))
                (local.get $inv2_32)))
            (local.set $rPhase (f64x2.extract_lane 0 (local.get $r23)))
            (local.set $rSeed  (f64x2.extract_lane 1 (local.get $r23)))
            (local.set $rBand  (call $hash_cell (local.get $seedLo) (local.get $cellS) (local.get $cellU) (i32.const 0xbc13)))

            (local.set $shallowFade (call $smoothstep (f64.const -1.2) (f64.const -3.0) (local.get $h)))
            (local.set $deepFade (f64.sub (f64.const 1.0) (call $smoothstep (f64.const -12.5) (f64.const -16.0) (local.get $h))))
            (local.set $clarity
              (call $clamp
                (f64.add (f64.const 0.35) (f64.mul (f64.mul (f64.const 0.65) (local.get $shallowFade)) (local.get $deepFade)))
                (f64.const 0.25)
                (f64.const 1.0)))
            (local.set $floorZ (f64.add (local.get $h) (f64.const 0.12)))
            (local.set $beamDepthM (call $clamp (f64.sub (f64.const -0.05) (local.get $floorZ)) (f64.const 1.0) (f64.const 15.8)))
            (local.set $intensity
              (call $clamp
                (f64.mul (f64.mul (local.get $biomeScale) (local.get $clarity))
                  (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (local.get $rSpan))))
                (f64.const 0.28)
                (f64.const 1.0)))

            (v128.store offset=0 align=8 (local.get $dst)
              (f64x2.replace_lane 1 (f64x2.splat (f64.load offset=0 (local.get $off8))) (f64.load offset=8192 (local.get $off8))))
            (v128.store offset=16 align=8 (local.get $dst)
              (f64x2.replace_lane 1 (f64x2.splat (local.get $floorZ)) (f64.load offset=16384 (local.get $off8))))
            (v128.store offset=32 align=8 (local.get $dst)
              (f64x2.replace_lane 1
                (f64x2.splat (local.get $beamDepthM))
                (f64.add (f64.const 0.22) (f64.mul (f64.const 0.34) (f64x2.extract_lane 0 (local.get $r01))))))
            (v128.store offset=48 align=8 (local.get $dst)
              (f64x2.replace_lane 1
                (f64x2.splat (f64.add (f64.const 0.85) (f64.mul (f64.const 0.55) (f64x2.extract_lane 1 (local.get $r01)))))
                (local.get $rSeed)))
            (v128.store offset=64 align=8 (local.get $dst)
              (f64x2.replace_lane 1 (f64x2.splat (local.get $intensity)) (local.get $rPhase)))
            (v128.store offset=80 align=8 (local.get $dst)
              (f64x2.replace_lane 1 (f64x2.splat (local.get $clarity)) (f64.mul (f64.sub (local.get $rBand) (f64.const 0.5)) (f64.const 0.4))))

            (local.set $dst (i32.add (local.get $dst) (i32.const 96)))
            (local.set $outCount (i32.add (local.get $outCount) (i32.const 1)))
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $L)
      )
    )
    (local.get $outCount)
  )

  ;; Export 3: Distance-culls anchors and packs GPU Float32 instances at 147456; returns visibleCount.
  (func (export "packLagoonShafts")
    (param $anchorCount i32) (param $camS f64) (param $camU f64) (param $circ f64)
    (param $farDistSq f64) (param $sunStrength f64) (param $maxInstances i32)
    (result i32)
    (local $i i32) (local $visible i32) (local $src i32) (local $dst i32)
    (local $hasCirc i32) (local $half f64) (local $absS f64) (local $absU f64) (local $dS f64) (local $dU f64)
    (local $sunVec v128) (local $cLo v128) (local $cHi v128) (local $dsdu32 v128) (local $v2_32 v128) (local $v4_32 v128) (local $v6_32 v128) (local $v8_32 v128) (local $v10_32 v128)

    (local.set $hasCirc (f64.gt (local.get $circ) (f64.const 0.0)))
    (local.set $half (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $sunVec (f64x2.replace_lane 1 (f64x2.splat (local.get $sunStrength)) (f64.const 1.0)))
    (local.set $cLo (v128.const f64x2 0.2 -inf))
    (local.set $cHi (v128.const f64x2 1.0 inf))
    (local.set $visible (i32.const 0))
    (local.set $src (i32.const 49152))
    (local.set $dst (i32.const 147456))
    (local.set $i (i32.const 0))

    (block $done
      (loop $L
        (br_if $done (i32.or (i32.ge_s (local.get $i) (local.get $anchorCount)) (i32.ge_s (local.get $visible) (local.get $maxInstances))))
        (local.set $absS (f64.load offset=0 (local.get $src)))
        (local.set $absU (f64.load offset=8 (local.get $src)))
        (if (local.get $hasCirc)
          (then
            (local.set $dS (f64.sub (call $floor_mod (f64.add (f64.sub (local.get $absS) (local.get $camS)) (local.get $half)) (local.get $circ)) (local.get $half))))
          (else
            (local.set $dS (f64.sub (local.get $absS) (local.get $camS)))))
        (local.set $dU (f64.sub (local.get $absU) (local.get $camU)))

        (if (f64.le (f64.add (f64.mul (local.get $dS) (local.get $dS)) (f64.mul (local.get $dU) (local.get $dU))) (local.get $farDistSq))
          (then
            (local.set $dsdu32 (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (local.get $dS)) (local.get $dU))))
            (local.set $v2_32  (f32x4.demote_f64x2_zero (v128.load offset=16 align=8 (local.get $src))))
            (local.set $v4_32  (f32x4.demote_f64x2_zero (v128.load offset=32 align=8 (local.get $src))))
            (local.set $v6_32  (f32x4.demote_f64x2_zero (v128.load offset=48 align=8 (local.get $src))))
            (local.set $v8_32
              (f32x4.demote_f64x2_zero
                (f64x2.min
                  (f64x2.max (f64x2.mul (v128.load offset=64 align=8 (local.get $src)) (local.get $sunVec)) (local.get $cLo))
                  (local.get $cHi))))
            (local.set $v10_32 (f32x4.demote_f64x2_zero (v128.load offset=80 align=8 (local.get $src))))
            (v128.store offset=0 align=4 (local.get $dst)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $dsdu32) (local.get $v2_32)))
            (v128.store offset=16 align=4 (local.get $dst)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v4_32) (local.get $v6_32)))
            (v128.store offset=32 align=4 (local.get $dst)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v8_32) (local.get $v10_32)))
            (local.set $dst (i32.add (local.get $dst) (i32.const 48)))
            (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
          )
        )
        (local.set $src (i32.add (local.get $src) (i32.const 96)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )
    (local.get $visible)
  )
)

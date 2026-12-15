;; Hand-written zero-import synchronous WebAssembly kernel for
;; `packages/worldgen/src/water/network/{province,lakes}.ts` (#1502).
;;
;; Memory layout:
;;   [0..4)    i32  nearestCell out cx
;;   [4..8)    i32  nearestCell out cy
;;   [8..16)   f64  nearestCell out d2
;;   [16..)         caller-managed slices for lakes / neighbours output
(module
  (memory (export "mem") 2 256)

  (func $lane (param $h i32) (param $v i32) (result i32)
    (local.set $h (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d))))
    (local.set $h (i32.rotl (local.get $h) (i32.const 17)))
    (i32.mul (local.get $h) (i32.const 0x27d4eb2f))
  )

  ;; Exact xxHash32 two-lane lattice hash matching `@arcward/rng` `hash2` bit-for-bit.
  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $wrapX (param $x i32) (param $period i32) (result i32)
    (local $wx i32)
    (local.set $wx (i32.rem_s (local.get $x) (local.get $period)))
    (if (i32.lt_s (local.get $wx) (i32.const 0))
      (then (local.set $wx (i32.add (local.get $wx) (local.get $period))))
    )
    (local.get $wx)
  )

  (func $siteHash (param $seed i32) (param $period i32) (param $cx i32) (param $cy i32) (result i32)
    (call $hash2 (local.get $seed) (call $wrapX (local.get $cx) (local.get $period)) (local.get $cy))
  )

  ;; Vectorized 4-lane xxHash32 matching `$hash2` bit-for-bit across lanes 0..3.
  (func $hash2_x4 (param $seed i32) (param $vx v128) (param $vy v128) (result v128)
    (local $h v128)
    (local $mulLane v128)
    (local $mulFin v128)
    (local.set $mulLane (i32x4.splat (i32.const 0xc2b2ae3d)))
    (local.set $mulFin (i32x4.splat (i32.const 0x27d4eb2f)))
    (local.set $h (i32x4.splat (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8))))

    (local.set $h (i32x4.add (local.get $h) (i32x4.mul (local.get $vx) (local.get $mulLane))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulFin)))

    (local.set $h (i32x4.add (local.get $h) (i32x4.mul (local.get $vy) (local.get $mulLane))))
    (local.set $h (v128.or (i32x4.shl (local.get $h) (i32.const 17)) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulFin)))

    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32x4.mul (local.get $h) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32x4.mul (local.get $h) (local.get $mulLane)))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16)))
  )

  ;; Computes f64x2 squared Euclidean distance to (vx, vy) for low 2 lanes of (cx, cy, h).
  (func $d2Pair
    (param $vx v128) (param $vy v128)
    (param $cx v128) (param $cy v128) (param $h v128)
    (result v128)
    (local $mask v128) (local $q25 v128) (local $jScale v128)
    (local $jx v128) (local $jy v128) (local $sx v128) (local $sy v128)
    (local $dx v128) (local $dy v128)
    (local.set $mask (i32x4.splat (i32.const 0x3ff)))
    (local.set $q25 (f64x2.splat (f64.const 0.25)))
    (local.set $jScale (f64x2.splat (f64.const 0.00048828125)))

    (local.set $jx (f64x2.convert_low_i32x4_u (v128.and (local.get $h) (local.get $mask))))
    (local.set $jy (f64x2.convert_low_i32x4_u (v128.and (i32x4.shr_u (local.get $h) (i32.const 10)) (local.get $mask))))
    (local.set $sx
      (f64x2.add
        (f64x2.add (f64x2.convert_low_i32x4_s (local.get $cx)) (local.get $q25))
        (f64x2.mul (local.get $jx) (local.get $jScale))
      )
    )
    (local.set $sy
      (f64x2.add
        (f64x2.add (f64x2.convert_low_i32x4_s (local.get $cy)) (local.get $q25))
        (f64x2.mul (local.get $jy) (local.get $jScale))
      )
    )
    (local.set $dx (f64x2.sub (local.get $vx) (local.get $sx)))
    (local.set $dy (f64x2.sub (local.get $vy) (local.get $sy)))
    (f64x2.add (f64x2.mul (local.get $dx) (local.get $dx)) (f64x2.mul (local.get $dy) (local.get $dy)))
  )

  ;; siteX / siteY use exact binary fractions (0.25 = 2^-2, JITTER_SCALE = 0.5/1024 = 2^-11).
  (func $siteX (param $cx i32) (param $h i32) (result f64)
    (f64.add
      (f64.add (f64.convert_i32_s (local.get $cx)) (f64.const 0.25))
      (f64.mul
        (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x3ff)))
        (f64.const 0.00048828125)
      )
    )
  )

  (func $siteY (param $cy i32) (param $h i32) (result f64)
    (f64.add
      (f64.add (f64.convert_i32_s (local.get $cy)) (f64.const 0.25))
      (f64.mul
        (f64.convert_i32_u (i32.and (i32.shr_u (local.get $h) (i32.const 10)) (i32.const 0x3ff)))
        (f64.const 0.00048828125)
      )
    )
  )

  ;; Stores (bx, by, bestD2) at [0], [4], [8].
  ;; Computes all 9 Voronoi site hashes via i32x4 ($hash2_x4) + squared distances via f64x2 ($d2Pair).
  (func (export "nearestCell")
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (local $ix i32) (local $iy i32) (local $bx i32) (local $by i32)
    (local $x0 i32) (local $x2 i32) (local $y0 i32) (local $y2 i32)
    (local $w0 i32) (local $w1 i32) (local $w2 i32) (local $t i32)
    (local $wAll v128) (local $wAll2 v128)
    (local $xAll v128) (local $xAll2 v128)
    (local $yVec0 v128) (local $yVec1 v128)
    (local $vh0 v128) (local $vh1 v128) (local $h8 i32)
    (local $vx v128) (local $vy v128)
    (local $d2_01 v128) (local $d2_23 v128) (local $d2_45 v128) (local $d2_67 v128)
    (local $best f64) (local $d f64) (local $dx f64) (local $dy f64)

    (local.set $ix (i32.trunc_f64_s (f64.floor (local.get $x))))
    (local.set $iy (i32.trunc_f64_s (f64.floor (local.get $y))))
    (local.set $x0 (i32.sub (local.get $ix) (i32.const 1)))
    (local.set $x2 (i32.add (local.get $ix) (i32.const 1)))
    (local.set $y0 (i32.sub (local.get $iy) (i32.const 1)))
    (local.set $y2 (i32.add (local.get $iy) (i32.const 1)))

    (local.set $w0 (call $wrapX (local.get $x0) (local.get $period)))
    (if (i32.ge_s (local.get $period) (i32.const 3))
      (then
        (local.set $t (i32.add (local.get $w0) (i32.const 1)))
        (local.set $w1 (select (i32.const 0) (local.get $t) (i32.eq (local.get $t) (local.get $period))))
        (local.set $t (i32.add (local.get $w1) (i32.const 1)))
        (local.set $w2 (select (i32.const 0) (local.get $t) (i32.eq (local.get $t) (local.get $period))))
      )
      (else
        (local.set $w1 (call $wrapX (local.get $ix) (local.get $period)))
        (local.set $w2 (call $wrapX (local.get $x2) (local.get $period)))
      )
    )

    (local.set $wAll (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $w0)) (local.get $w1)) (local.get $w2)))
    (local.set $wAll2 (i8x16.shuffle 4 5 6 7 8 9 10 11 0 1 2 3 4 5 6 7 (local.get $wAll) (local.get $wAll)))
    (local.set $xAll (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $x0)) (local.get $ix)) (local.get $x2)))
    (local.set $xAll2 (i8x16.shuffle 4 5 6 7 8 9 10 11 0 1 2 3 4 5 6 7 (local.get $xAll) (local.get $xAll)))
    (local.set $yVec0 (i32x4.replace_lane 3 (i32x4.splat (local.get $y0)) (local.get $iy)))
    (local.set $yVec1 (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $iy)) (local.get $y2)) (local.get $y2)))

    (local.set $vh0 (call $hash2_x4 (local.get $seed) (local.get $wAll) (local.get $yVec0)))
    (local.set $vh1 (call $hash2_x4 (local.get $seed) (local.get $wAll2) (local.get $yVec1)))
    (local.set $h8 (call $hash2 (local.get $seed) (local.get $w2) (local.get $y2)))

    (local.set $vx (f64x2.splat (local.get $x)))
    (local.set $vy (f64x2.splat (local.get $y)))

    (local.set $d2_01 (call $d2Pair (local.get $vx) (local.get $vy) (local.get $xAll) (local.get $yVec0) (local.get $vh0)))
    (local.set $d2_23
      (call $d2Pair
        (local.get $vx) (local.get $vy)
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $xAll) (local.get $xAll))
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $yVec0) (local.get $yVec0))
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vh0) (local.get $vh0))
      )
    )
    (local.set $d2_45 (call $d2Pair (local.get $vx) (local.get $vy) (local.get $xAll2) (local.get $yVec1) (local.get $vh1)))
    (local.set $d2_67
      (call $d2Pair
        (local.get $vx) (local.get $vy)
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $xAll2) (local.get $xAll2))
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $yVec1) (local.get $yVec1))
        (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vh1) (local.get $vh1))
      )
    )

    (local.set $bx (local.get $ix))
    (local.set $by (local.get $iy))
    (local.set $best (f64.const inf))

    (local.set $d (f64x2.extract_lane 0 (local.get $d2_01)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x0)) (local.set $by (local.get $y0)))
    )
    (local.set $d (f64x2.extract_lane 1 (local.get $d2_01)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $ix)) (local.set $by (local.get $y0)))
    )
    (local.set $d (f64x2.extract_lane 0 (local.get $d2_23)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x2)) (local.set $by (local.get $y0)))
    )
    (local.set $d (f64x2.extract_lane 1 (local.get $d2_23)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x0)) (local.set $by (local.get $iy)))
    )
    (local.set $d (f64x2.extract_lane 0 (local.get $d2_45)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $ix)) (local.set $by (local.get $iy)))
    )
    (local.set $d (f64x2.extract_lane 1 (local.get $d2_45)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x2)) (local.set $by (local.get $iy)))
    )
    (local.set $d (f64x2.extract_lane 0 (local.get $d2_67)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x0)) (local.set $by (local.get $y2)))
    )
    (local.set $d (f64x2.extract_lane 1 (local.get $d2_67)))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $ix)) (local.set $by (local.get $y2)))
    )
    (local.set $dx (f64.sub (local.get $x) (call $siteX (local.get $x2) (local.get $h8))))
    (local.set $dy (f64.sub (local.get $y) (call $siteY (local.get $y2) (local.get $h8))))
    (local.set $d (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
    (if (f64.lt (local.get $d) (local.get $best))
      (then (local.set $best (local.get $d)) (local.set $bx (local.get $x2)) (local.set $by (local.get $y2)))
    )

    (i32.store (i32.const 0) (local.get $bx))
    (i32.store (i32.const 4) (local.get $by))
    (f64.store (i32.const 8) (local.get $best))
  )

  ;; Returns 1 iff no site other than A and B is strictly nearer (x, y) than A (`r2`).
  ;; Uses per-row i32x4 $hash2_x4 + f64x2 $d2Pair with early exit after each row.
  (func $onlyPairNearestR2
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (param $ax i32) (param $ay i32) (param $bx i32) (param $by i32) (param $r2 f64)
    (result i32)
    (local $dx f64) (local $dy f64)
    (local $ix i32) (local $iy i32) (local $x0 i32) (local $x2 i32)
    (local $w0 i32) (local $w1 i32) (local $w2 i32) (local $t i32) (local $oy i32) (local $cy i32)
    (local $wRow v128) (local $xRow v128) (local $yRow v128) (local $vh v128)
    (local $vx v128) (local $vy v128) (local $vecR2 v128) (local $d2p v128)
    (local $vAx v128) (local $vBx v128) (local $eqRow v128) (local $h2 i32) (local $mA v128) (local $mB v128)

    (local.set $ix (i32.trunc_f64_s (f64.floor (local.get $x))))
    (local.set $iy (i32.trunc_f64_s (f64.floor (local.get $y))))
    (local.set $x0 (i32.sub (local.get $ix) (i32.const 1)))
    (local.set $x2 (i32.add (local.get $ix) (i32.const 1)))
    (local.set $w0 (call $wrapX (local.get $x0) (local.get $period)))
    (if (i32.ge_s (local.get $period) (i32.const 3))
      (then
        (local.set $t (i32.add (local.get $w0) (i32.const 1)))
        (local.set $w1 (select (i32.const 0) (local.get $t) (i32.eq (local.get $t) (local.get $period))))
        (local.set $t (i32.add (local.get $w1) (i32.const 1)))
        (local.set $w2 (select (i32.const 0) (local.get $t) (i32.eq (local.get $t) (local.get $period))))
      )
      (else
        (local.set $w1 (call $wrapX (local.get $ix) (local.get $period)))
        (local.set $w2 (call $wrapX (local.get $x2) (local.get $period)))
      )
    )

    (local.set $wRow (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $w0)) (local.get $w1)) (local.get $w2)))
    (local.set $xRow (i32x4.replace_lane 2 (i32x4.replace_lane 1 (i32x4.splat (local.get $x0)) (local.get $ix)) (local.get $x2)))
    (local.set $vx (f64x2.splat (local.get $x)))
    (local.set $vy (f64x2.splat (local.get $y)))
    (local.set $vecR2 (f64x2.splat (local.get $r2)))
    (local.set $vAx (i32x4.splat (local.get $ax)))
    (local.set $vBx (i32x4.splat (local.get $bx)))

    (local.set $oy (i32.const -1))
    (loop $yLoop
      (local.set $cy (i32.add (local.get $iy) (local.get $oy)))
      (local.set $yRow (i32x4.splat (local.get $cy)))
      (local.set $vh (call $hash2_x4 (local.get $seed) (local.get $wRow) (local.get $yRow)))
      (local.set $d2p (call $d2Pair (local.get $vx) (local.get $vy) (local.get $xRow) (local.get $yRow) (local.get $vh)))
      (local.set $mA (i32x4.splat (i32.sub (i32.const 0) (i32.eq (local.get $cy) (local.get $ay)))))
      (local.set $mB (i32x4.splat (i32.sub (i32.const 0) (i32.eq (local.get $cy) (local.get $by)))))
      (local.set $eqRow
        (v128.or
          (v128.and (i32x4.eq (local.get $xRow) (local.get $vAx)) (local.get $mA))
          (v128.and (i32x4.eq (local.get $xRow) (local.get $vBx)) (local.get $mB))
        )
      )
      (if (v128.any_true (v128.andnot (f64x2.lt (local.get $d2p) (local.get $vecR2)) (i64x2.extend_low_i32x4_s (local.get $eqRow))))
        (then (return (i32.const 0)))
      )
      (if (i32.eqz (i32x4.extract_lane 2 (local.get $eqRow)))
        (then
          (local.set $h2 (i32x4.extract_lane 2 (local.get $vh)))
          (local.set $dx (f64.sub (local.get $x) (call $siteX (local.get $x2) (local.get $h2))))
          (local.set $dy (f64.sub (local.get $y) (call $siteY (local.get $cy) (local.get $h2))))
          (if (f64.lt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))) (local.get $r2))
            (then (return (i32.const 0)))
          )
        )
      )
      (local.set $oy (i32.add (local.get $oy) (i32.const 1)))
      (br_if $yLoop (i32.le_s (local.get $oy) (i32.const 1)))
    )
    (i32.const 1)
  )

  (func (export "onlyPairNearest")
    (param $seed i32) (param $period i32) (param $x f64) (param $y f64)
    (param $ax i32) (param $ay i32) (param $bx i32) (param $by i32)
    (result i32)
    (local $ha i32) (local $dx f64) (local $dy f64)
    (local.set $ha (call $siteHash (local.get $seed) (local.get $period) (local.get $ax) (local.get $ay)))
    (local.set $dx (f64.sub (local.get $x) (call $siteX (local.get $ax) (local.get $ha))))
    (local.set $dy (f64.sub (local.get $y) (call $siteY (local.get $ay) (local.get $ha))))
    (call $onlyPairNearestR2
      (local.get $seed) (local.get $period) (local.get $x) (local.get $y)
      (local.get $ax) (local.get $ay) (local.get $bx) (local.get $by)
      (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy)))
    )
  )

  ;; Computes sorted ascending Gabriel border neighbours of (cellS, cellU) into outPtr (i32[]).
  (func (export "neighboursOf")
    (param $seed i32) (param $period i32) (param $cellS i32) (param $cellU i32) (param $outPtr i32)
    (result i32)
    (local $id i32) (local $count i32)
    (local $dy i32) (local $dx i32) (local $cy i32) (local $wx i32) (local $nid i32)
    (local $k i32) (local $dup i32)
    (local $lo i32) (local $hi i32) (local $ax i32) (local $ay i32) (local $bx i32) (local $by i32)
    (local $d i32) (local $absDx i32) (local $absDy i32) (local $ha i32) (local $hb i32)
    (local $xA f64) (local $yA f64) (local $mx f64) (local $my f64) (local $ddx f64) (local $ddy f64)
    (local $i i32) (local $key i32) (local $j i32) (local $cur i32)

    (local.set $id (i32.add (i32.mul (local.get $cellS) (i32.const 8)) (i32.add (local.get $cellU) (i32.const 4))))
    (local.set $count (i32.const 0))

    (local.set $dy (i32.const -2))
    (loop $dyLoop
      (local.set $cy (i32.add (local.get $cellU) (local.get $dy)))
      (if (i32.and (i32.ge_s (local.get $cy) (i32.const -3)) (i32.le_s (local.get $cy) (i32.const 2)))
        (then
          (local.set $dx (i32.const -2))
          (loop $dxLoop
            (if (i32.or (i32.ne (local.get $dx) (i32.const 0)) (i32.ne (local.get $dy) (i32.const 0)))
              (then
                (local.set $wx (i32.add (local.get $cellS) (local.get $dx)))
                (if (i32.and
                      (i32.ge_s (local.get $period) (i32.const 3))
                      (i32.and (i32.ge_s (local.get $cellS) (i32.const 0)) (i32.lt_s (local.get $cellS) (local.get $period)))
                    )
                  (then
                    (if (i32.lt_s (local.get $wx) (i32.const 0))
                      (then (local.set $wx (i32.add (local.get $wx) (local.get $period))))
                      (else
                        (if (i32.ge_s (local.get $wx) (local.get $period))
                          (then (local.set $wx (i32.sub (local.get $wx) (local.get $period))))
                        )
                      )
                    )
                  )
                  (else (local.set $wx (call $wrapX (local.get $wx) (local.get $period))))
                )
                (local.set $nid (i32.add (i32.mul (local.get $wx) (i32.const 8)) (i32.add (local.get $cy) (i32.const 4))))
                (if (i32.ne (local.get $nid) (local.get $id))
                  (then
                    (local.set $dup (i32.const 0))
                    (local.set $k (i32.const 0))
                    (block $dupDone
                      (loop $dupLoop
                        (br_if $dupDone (i32.ge_s (local.get $k) (local.get $count)))
                        (if (i32.eq
                              (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $k) (i32.const 2))))
                              (local.get $nid)
                            )
                          (then
                            (local.set $dup (i32.const 1))
                            (br $dupDone)
                          )
                        )
                        (local.set $k (i32.add (local.get $k) (i32.const 1)))
                        (br $dupLoop)
                      )
                    )
                    (if (i32.eqz (local.get $dup))
                      (then
                        (if (i32.lt_s (local.get $id) (local.get $nid))
                          (then
                            (local.set $lo (local.get $id))
                            (local.set $hi (local.get $nid))
                          )
                          (else
                            (local.set $lo (local.get $nid))
                            (local.set $hi (local.get $id))
                          )
                        )
                        (local.set $ax (i32.shr_s (local.get $lo) (i32.const 3)))
                        (local.set $ay (i32.sub (i32.and (local.get $lo) (i32.const 7)) (i32.const 4)))
                        (local.set $bx (i32.shr_s (local.get $hi) (i32.const 3)))
                        (local.set $by (i32.sub (i32.and (local.get $hi) (i32.const 7)) (i32.const 4)))
                        (local.set $d (i32.sub (local.get $bx) (local.get $ax)))
                        (if (i32.gt_s (i32.shl (local.get $d) (i32.const 1)) (local.get $period))
                          (then (local.set $bx (i32.sub (local.get $bx) (local.get $period))))
                          (else
                            (if (i32.lt_s (i32.shl (local.get $d) (i32.const 1)) (i32.sub (i32.const 0) (local.get $period)))
                              (then (local.set $bx (i32.add (local.get $bx) (local.get $period))))
                            )
                          )
                        )
                        (local.set $absDx (i32.sub (local.get $bx) (local.get $ax)))
                        (if (i32.lt_s (local.get $absDx) (i32.const 0))
                          (then (local.set $absDx (i32.sub (i32.const 0) (local.get $absDx))))
                        )
                        (local.set $absDy (i32.sub (local.get $by) (local.get $ay)))
                        (if (i32.lt_s (local.get $absDy) (i32.const 0))
                          (then (local.set $absDy (i32.sub (i32.const 0) (local.get $absDy))))
                        )
                        (if (i32.and (i32.le_s (local.get $absDx) (i32.const 2)) (i32.le_s (local.get $absDy) (i32.const 2)))
                          (then
                            (local.set $ha (call $hash2 (local.get $seed) (local.get $ax) (local.get $ay)))
                            (local.set $hb
                              (call $hash2
                                (local.get $seed)
                                (select (local.get $wx) (local.get $cellS) (i32.lt_s (local.get $id) (local.get $nid)))
                                (local.get $by)
                              )
                            )
                            (local.set $xA (call $siteX (local.get $ax) (local.get $ha)))
                            (local.set $yA (call $siteY (local.get $ay) (local.get $ha)))
                            (local.set $mx (f64.mul (f64.add (local.get $xA) (call $siteX (local.get $bx) (local.get $hb))) (f64.const 0.5)))
                            (local.set $my (f64.mul (f64.add (local.get $yA) (call $siteY (local.get $by) (local.get $hb))) (f64.const 0.5)))
                            (local.set $ddx (f64.sub (local.get $mx) (local.get $xA)))
                            (local.set $ddy (f64.sub (local.get $my) (local.get $yA)))
                            (if (call $onlyPairNearestR2
                                  (local.get $seed) (local.get $period) (local.get $mx) (local.get $my)
                                  (local.get $ax) (local.get $ay) (local.get $bx) (local.get $by)
                                  (f64.add (f64.mul (local.get $ddx) (local.get $ddx)) (f64.mul (local.get $ddy) (local.get $ddy)))
                                )
                              (then
                                (i32.store
                                  (i32.add (local.get $outPtr) (i32.shl (local.get $count) (i32.const 2)))
                                  (local.get $nid)
                                )
                                (local.set $count (i32.add (local.get $count) (i32.const 1)))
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
            (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
            (br_if $dxLoop (i32.le_s (local.get $dx) (i32.const 2)))
          )
        )
      )
      (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
      (br_if $dyLoop (i32.le_s (local.get $dy) (i32.const 2)))
    )

    ;; Insertion sort ascending (count <= 24).
    (local.set $i (i32.const 1))
    (block $sortDone
      (loop $sortOuter
        (br_if $sortDone (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $key (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $shiftDone
          (loop $shiftLoop
            (br_if $shiftDone (i32.lt_s (local.get $j) (i32.const 0)))
            (local.set $cur (i32.load (i32.add (local.get $outPtr) (i32.shl (local.get $j) (i32.const 2)))))
            (br_if $shiftDone (i32.le_s (local.get $cur) (local.get $key)))
            (i32.store
              (i32.add (local.get $outPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
              (local.get $cur)
            )
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $shiftLoop)
          )
        )
        (i32.store
          (i32.add (local.get $outPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
          (local.get $key)
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sortOuter)
      )
    )
    (local.get $count)
  )

  ;; Closed-basin terminal lake solver (`lakes.ts` `terminalLakes` loop).
  ;; Resets posPtr[order[t]] = -1 cleanly on exit. Returns optimal lake cell count k >= 1.
  (func (export "solveTerminalBasin")
    (param $size i32) (param $target i32) (param $minInflowM f64)
    (param $orderPtr i32) (param $posPtr i32) (param $downPtr i32)
    (param $levelPtr i32) (param $prefMaxPtr i32) (param $badPtr i32)
    (result i32)
    (local $t i32) (local $c i32) (local $d i32) (local $pd i32)
    (local $lo i32) (local $hi i32) (local $mid i32)
    (local $l f64) (local $prevMax f64) (local $lc f64)
    (local $badAddr i32) (local $kk i32) (local $run i32) (local $k i32)

    ;; Pass 1: pos[c] = t, prefMax[t], zero bad[0..size+2)
    (local.set $t (i32.const 0))
    (block $p1Done
      (loop $p1Loop
        (br_if $p1Done (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (i32.store (i32.add (local.get $posPtr) (i32.shl (local.get $c) (i32.const 2))) (local.get $t))
        (local.set $l (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $c) (i32.const 3)))))
        (if (i32.gt_s (local.get $t) (i32.const 0))
          (then
            (if (f64.gt (local.get $prevMax) (local.get $l))
              (then (local.set $l (local.get $prevMax)))
            )
          )
        )
        (local.set $prevMax (local.get $l))
        (f64.store (i32.add (local.get $prefMaxPtr) (i32.shl (local.get $t) (i32.const 3))) (local.get $l))
        (i32.store (i32.add (local.get $badPtr) (i32.shl (local.get $t) (i32.const 2))) (i32.const 0))
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $p1Loop)
      )
    )
    (i32.store (i32.add (local.get $badPtr) (i32.shl (local.get $size) (i32.const 2))) (i32.const 0))
    (i32.store (i32.add (local.get $badPtr) (i32.shl (i32.add (local.get $size) (i32.const 1)) (i32.const 2))) (i32.const 0))

    ;; Pass 2: binary-search bad intervals [lo, t]
    (local.set $t (i32.const 1))
    (block $p2Done
      (loop $p2Loop
        (br_if $p2Done (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (local.set $d (i32.load (i32.add (local.get $downPtr) (i32.shl (local.get $c) (i32.const 2)))))
        (if (i32.ge_s (local.get $d) (i32.const 0))
          (then
            (local.set $pd (i32.load (i32.add (local.get $posPtr) (i32.shl (local.get $d) (i32.const 2)))))
            (if (i32.and (i32.ge_s (local.get $pd) (i32.const 0)) (i32.lt_s (local.get $pd) (local.get $t)))
              (then
                (local.set $lc (f64.load (i32.add (local.get $levelPtr) (i32.shl (local.get $c) (i32.const 3)))))
                (local.set $lo (i32.add (local.get $pd) (i32.const 1)))
                (local.set $hi (i32.add (local.get $t) (i32.const 1)))
                (block $bsDone
                  (loop $bsLoop
                    (br_if $bsDone (i32.ge_s (local.get $lo) (local.get $hi)))
                    (local.set $mid (i32.shr_s (i32.add (local.get $lo) (local.get $hi)) (i32.const 1)))
                    (if (f64.gt
                          (f64.load (i32.add (local.get $prefMaxPtr) (i32.shl (i32.sub (local.get $mid) (i32.const 1)) (i32.const 3))))
                          (local.get $lc)
                        )
                      (then (local.set $hi (local.get $mid)))
                      (else (local.set $lo (i32.add (local.get $mid) (i32.const 1))))
                    )
                    (br $bsLoop)
                  )
                )
                (if (i32.le_s (local.get $lo) (local.get $t))
                  (then
                    (local.set $badAddr (i32.add (local.get $badPtr) (i32.shl (local.get $lo) (i32.const 2))))
                    (i32.store (local.get $badAddr) (i32.add (i32.load (local.get $badAddr)) (i32.const 1)))
                    (local.set $badAddr (i32.add (local.get $badPtr) (i32.shl (i32.add (local.get $t) (i32.const 1)) (i32.const 2))))
                    (i32.store (local.get $badAddr) (i32.sub (i32.load (local.get $badAddr)) (i32.const 1)))
                  )
                )
              )
            )
          )
        )
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $p2Loop)
      )
    )

    ;; Pass 3: sweep prefix sum up to target
    (local.set $k (i32.const 1))
    (local.set $run (i32.const 0))
    (local.set $kk (i32.const 1))
    (block $p3Done
      (loop $p3Loop
        (br_if $p3Done (i32.gt_s (local.get $kk) (local.get $target)))
        (local.set $run
          (i32.add
            (local.get $run)
            (i32.load (i32.add (local.get $badPtr) (i32.shl (local.get $kk) (i32.const 2))))
          )
        )
        (if (i32.eqz (local.get $run))
          (then
            (if (f64.le
                  (f64.load (i32.add (local.get $prefMaxPtr) (i32.shl (i32.sub (local.get $kk) (i32.const 1)) (i32.const 3))))
                  (local.get $minInflowM)
                )
              (then (local.set $k (local.get $kk)))
            )
          )
        )
        (local.set $kk (i32.add (local.get $kk) (i32.const 1)))
        (br $p3Loop)
      )
    )

    ;; Cleanup: reset pos[c] = -1
    (local.set $t (i32.const 0))
    (block $cleanDone
      (loop $cleanLoop
        (br_if $cleanDone (i32.ge_s (local.get $t) (local.get $size)))
        (local.set $c (i32.load (i32.add (local.get $orderPtr) (i32.shl (local.get $t) (i32.const 2)))))
        (i32.store (i32.add (local.get $posPtr) (i32.shl (local.get $c) (i32.const 2))) (i32.const -1))
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $cleanLoop)
      )
    )
    (local.get $k)
  )

  ;; Zero-alloc 4-connected BFS filter (`lakes.ts` `keepFourConnected`).
  ;; Expects tagPtr[0..nx*ny) to be all 0 on entry; restores all 0 on exit.
  (func (export "filterFourConnected")
    (param $nx i32) (param $ny i32) (param $wetCount i32) (param $deepest i32)
    (param $wetPtr i32) (param $tagPtr i32) (param $queuePtr i32)
    (result i32)
    (local $k i32) (local $c i32) (local $qHead i32) (local $qLen i32)
    (local $i i32) (local $j i32) (local $nb i32) (local $w i32) (local $keep i32)

    (if (i32.le_s (local.get $wetCount) (i32.const 1))
      (then (return (local.get $wetCount)))
    )

    (local.set $k (i32.const 0))
    (block $markDone
      (loop $markLoop
        (br_if $markDone (i32.ge_s (local.get $k) (local.get $wetCount)))
        (local.set $c (i32.load (i32.add (local.get $wetPtr) (i32.shl (local.get $k) (i32.const 2)))))
        (i32.store8 (i32.add (local.get $tagPtr) (local.get $c)) (i32.const 1))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $markLoop)
      )
    )

    (i32.store8 (i32.add (local.get $tagPtr) (local.get $deepest)) (i32.const 2))
    (i32.store (local.get $queuePtr) (local.get $deepest))
    (local.set $qHead (i32.const 0))
    (local.set $qLen (i32.const 1))

    (block $bfsDone
      (loop $bfsLoop
        (br_if $bfsDone (i32.ge_s (local.get $qHead) (local.get $qLen)))
        (local.set $c (i32.load (i32.add (local.get $queuePtr) (i32.shl (local.get $qHead) (i32.const 2)))))
        (local.set $qHead (i32.add (local.get $qHead) (i32.const 1)))
        (local.set $i (i32.rem_s (local.get $c) (local.get $nx)))
        (local.set $j (i32.div_s (local.get $c) (local.get $nx)))

        (if (i32.gt_s (local.get $i) (i32.const 0))
          (then
            (local.set $nb (i32.sub (local.get $c) (i32.const 1)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
          (then
            (local.set $nb (i32.add (local.get $c) (i32.const 1)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.gt_s (local.get $j) (i32.const 0))
          (then
            (local.set $nb (i32.sub (local.get $c) (local.get $nx)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (if (i32.lt_s (i32.add (local.get $j) (i32.const 1)) (local.get $ny))
          (then
            (local.set $nb (i32.add (local.get $c) (local.get $nx)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $nb))) (i32.const 1))
              (then
                (i32.store8 (i32.add (local.get $tagPtr) (local.get $nb)) (i32.const 2))
                (i32.store (i32.add (local.get $queuePtr) (i32.shl (local.get $qLen) (i32.const 2))) (local.get $nb))
                (local.set $qLen (i32.add (local.get $qLen) (i32.const 1)))
              )
            )
          )
        )
        (br $bfsLoop)
      )
    )

    ;; Compact wet[] in original order and clear tagPtr cleanly.
    (local.set $w (i32.const 0))
    (local.set $k (i32.const 0))
    (block $compDone
      (loop $compLoop
        (br_if $compDone (i32.ge_s (local.get $k) (local.get $wetCount)))
        (local.set $c (i32.load (i32.add (local.get $wetPtr) (i32.shl (local.get $k) (i32.const 2)))))
        (local.set $keep (i32.eq (i32.load8_u (i32.add (local.get $tagPtr) (local.get $c))) (i32.const 2)))
        (i32.store8 (i32.add (local.get $tagPtr) (local.get $c)) (i32.const 0))
        (if (local.get $keep)
          (then
            (i32.store (i32.add (local.get $wetPtr) (i32.shl (local.get $w) (i32.const 2))) (local.get $c))
            (local.set $w (i32.add (local.get $w) (i32.const 1)))
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $compLoop)
      )
    )
    (local.get $w)
  )

  ;; Emits counter-clockwise boundary edge pairs (a, b) into edgesPtr (i32[])
  ;; in exact row-major (j, i; N, E, S, W) order matching `lakes.ts` `outline`.
  (func (export "scanLakeEdges")
    (param $nx i32) (param $ny i32) (param $lakeIdxPtr i32) (param $targetIndex i32) (param $edgesPtr i32)
    (result i32)
    (local $vw i32) (local $j i32) (local $i i32) (local $idx i32) (local $edgeCount i32)
    (local $v00 i32) (local $v10 i32) (local $v01 i32) (local $v11 i32) (local $ptr i32)

    (local.set $vw (i32.add (local.get $nx) (i32.const 1)))
    (local.set $edgeCount (i32.const 0))
    (local.set $j (i32.const 0))

    (block $yDone
      (loop $yLoop
        (br_if $yDone (i32.ge_s (local.get $j) (local.get $ny)))
        (local.set $i (i32.const 0))
        (local.set $idx (i32.mul (local.get $j) (local.get $nx)))
        (block $xDone
          (loop $xLoop
            (br_if $xDone (i32.ge_s (local.get $i) (local.get $nx)))
            (if (i32.eq
                  (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (local.get $idx) (i32.const 1))))
                  (local.get $targetIndex)
                )
              (then
                (local.set $v00 (i32.add (i32.mul (local.get $j) (local.get $vw)) (local.get $i)))
                (local.set $v10 (i32.add (local.get $v00) (i32.const 1)))
                (local.set $v01 (i32.add (local.get $v00) (local.get $vw)))
                (local.set $v11 (i32.add (local.get $v01) (i32.const 1)))

                ;; Top: (i, j - 1)
                (if (if (result i32) (i32.eq (local.get $j) (i32.const 0))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.sub (local.get $idx) (local.get $nx)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v00))
                    (i32.store offset=4 (local.get $ptr) (local.get $v10))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Right: (i + 1, j)
                (if (if (result i32) (i32.eq (i32.add (local.get $i) (i32.const 1)) (local.get $nx))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.add (local.get $idx) (i32.const 1)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v10))
                    (i32.store offset=4 (local.get $ptr) (local.get $v11))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Bottom: (i, j + 1)
                (if (if (result i32) (i32.eq (i32.add (local.get $j) (i32.const 1)) (local.get $ny))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.add (local.get $idx) (local.get $nx)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v11))
                    (i32.store offset=4 (local.get $ptr) (local.get $v01))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
                ;; Left: (i - 1, j)
                (if (if (result i32) (i32.eq (local.get $i) (i32.const 0))
                      (then (i32.const 1))
                      (else
                        (i32.ne
                          (i32.load16_u (i32.add (local.get $lakeIdxPtr) (i32.shl (i32.sub (local.get $idx) (i32.const 1)) (i32.const 1))))
                          (local.get $targetIndex)
                        )
                      )
                    )
                  (then
                    (local.set $ptr (i32.add (local.get $edgesPtr) (i32.shl (local.get $edgeCount) (i32.const 3))))
                    (i32.store (local.get $ptr) (local.get $v01))
                    (i32.store offset=4 (local.get $ptr) (local.get $v00))
                    (local.set $edgeCount (i32.add (local.get $edgeCount) (i32.const 1)))
                  )
                )
              )
            )
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $xLoop)
          )
        )
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $yLoop)
      )
    )
    (local.get $edgeCount)
  )
)

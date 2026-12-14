;; Hand-written WebAssembly Text (WAT) Fixed-Width v128 SIMD deterministic 768x512 SDF glyph
;; atlas rasterizer for `@arcward/render` (`packages/render/src/inscriptions/wasm/atlas-kernel.wat`, #6115).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load on
;; main thread, Web Workers, and Node) with ZERO external imports, Fixed-Width v128 SIMD only
;; (no Relaxed SIMD ops), and bounded 8-page memory (524,288 B, no memory.grow).
;;
;; Memory layout (8 pages = 524,288 B):
;;   0      .. 95     : CELL_OFFSET[24] (i32 byte offset into STROKES)
;;   96     .. 191    : CELL_COUNT[24]  (i32 stroke count per concept slot 0..23)
;;   256    .. 64255  : STROKES[800]    (80 B = 10 * f64 per stroke)
;;     +0  kind (0=dot, 1=line, 2=arc)
;;     +8  cx | x1
;;     +16 cy | y1
;;     +24 r  | vx
;;     +32 s  | vy
;;     +40 len (<0 full) | lenSq
;;     +48 ax | invLenSq
;;     +56 ay
;;     +64 bx
;;     +72 by
;;   65536  .. 458751 : OUT_ATLAS (768 * 512 = 393,216 u8 texels)
;;   458752 .. 524287 : CELL_SDF  (128 * 128 = 16,384 f32 = 65,536 B active cell scratch)
(module
  (memory (export "mem") 8 8)

  ;; Branchless 4-lane full-quadrant atan2(y, x) in [-pi, pi] using f32x4 minimax polynomial
  (func $atan2_4 (param $y v128) (param $x v128) (result v128)
    (local $ax v128)
    (local $ay v128)
    (local $den v128)
    (local $z v128)
    (local $gt v128)
    (local $u v128)
    (local $u2 v128)
    (local $p v128)
    (local $a v128)
    (local $one4 v128)
    (local $zero4 v128)

    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $ax (f32x4.abs (local.get $x)))
    (local.set $ay (f32x4.abs (local.get $y)))
    (local.set $den (f32x4.max (local.get $ax) (local.get $ay)))
    (local.set $z
      (f32x4.div
        (f32x4.min (local.get $ax) (local.get $ay))
        (f32x4.max (local.get $den) (f32x4.splat (f32.const 1e-30)))
      )
    )
    (local.set $gt (f32x4.gt (local.get $z) (f32x4.splat (f32.const 0.41421356))))
    (local.set $u
      (v128.bitselect
        (f32x4.div (f32x4.sub (local.get $z) (local.get $one4)) (f32x4.add (local.get $z) (local.get $one4)))
        (local.get $z)
        (local.get $gt)
      )
    )
    (local.set $u2 (f32x4.mul (local.get $u) (local.get $u)))
    (local.set $p (f32x4.splat (f32.const 0.06666667))) ;; +1/15
    (local.set $p (f32x4.add (f32x4.splat (f32.const -0.07692308)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 0.09090909)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -0.11111111)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 0.14285714)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -0.2)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 0.33333333)) (f32x4.mul (local.get $u2) (local.get $p))))
    (local.set $p
      (f32x4.sub
        (local.get $u)
        (f32x4.mul (f32x4.mul (local.get $u) (local.get $u2)) (local.get $p))
      )
    )
    (local.set $a
      (v128.bitselect
        (f32x4.add (f32x4.splat (f32.const 0.78539816)) (local.get $p))
        (local.get $p)
        (local.get $gt)
      )
    )
    (local.set $a
      (v128.bitselect
        (f32x4.sub (f32x4.splat (f32.const 1.5707963)) (local.get $a))
        (local.get $a)
        (f32x4.gt (local.get $ay) (local.get $ax))
      )
    )
    (local.set $a
      (v128.bitselect
        (f32x4.sub (f32x4.splat (f32.const 3.1415927)) (local.get $a))
        (local.get $a)
        (f32x4.lt (local.get $x) (local.get $zero4))
      )
    )
    (v128.bitselect
      (f32x4.neg (local.get $a))
      (local.get $a)
      (f32x4.lt (local.get $y) (local.get $zero4))
    )
  )

  ;; Quantize 4 f32 SDF lanes in [<=0.0655 -> 0 .. -> 255] into packed i32x4 [0..255]
  (func $quantize4 (param $sdf v128) (result v128)
    (local $norm v128)
    (local.set $norm
      (f32x4.sub
        (f32x4.splat (f32.const 128.0))
        (f32x4.mul (local.get $sdf) (f32x4.splat (f32.const 1953.8462))) ;; 127 / 0.065
      )
    )
    (local.set $norm
      (f32x4.min
        (f32x4.splat (f32.const 255.0))
        (f32x4.max (f32x4.splat (f32.const 0.0)) (local.get $norm))
      )
    )
    (i32x4.trunc_sat_f32x4_u (f32x4.floor (f32x4.add (local.get $norm) (f32x4.splat (f32.const 0.5)))))
  )

  ;; Clamp [lo..hi] pixel range computed from [minUV..maxUV] into [0..127] (returns 1 if non-empty, packs (x0 | (x1 << 8)))
  ;; Helper returning min pixel index for minUV, or -1 if minUV*128 is > 128; handled inline per axis below.
  (func (export "rasterizeAtlas")
    (local $idx i32)
    (local $count i32)
    (local $sBase i32)
    (local $sEnd i32)
    (local $sPtr i32)
    (local $cellOutBase i32)
    (local $y i32)
    (local $x0 i32)
    (local $x1 i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $ax0 i32)
    (local $ax1 i32)
    (local $rowByteOff i32)
    (local $p i32)
    (local $pEnd i32)
    (local $dst i32)
    (local $kind f64)
    (local $cx f32)
    (local $cy f32)
    (local $vx f32)
    (local $vy f32)
    (local $r f32)
    (local $margin f32)
    (local $minX f32)
    (local $maxX f32)
    (local $minY f32)
    (local $maxY f32)
    (local $invLenSq f32)
    (local $arcLen f32)
    (local $dy f32)
    (local $lo i32)
    (local $hi i32)
    (local $doDot i32)
    (local $hasInnerRing i32)

    ;; SIMD vectors
    (local $one4 v128)
    (local $zero4 v128)
    (local $uLaneOff4 v128)
    (local $uStep4 v128)
    (local $uBase4 v128)
    (local $dxStart4 v128)
    (local $dx4 v128)
    (local $dy4 v128)
    (local $dy2_4 v128)
    (local $vx4 v128)
    (local $vy4 v128)
    (local $inv4 v128)
    (local $r4 v128)
    (local $pad4 v128)
    (local $d4 v128)
    (local $d2a v128)
    (local $t4 v128)
    (local $rx4 v128)
    (local $ry4 v128)
    (local $rMax2 v128)
    (local $rMin2 v128)
    (local $inRing v128)
    (local $tau4 v128)
    (local $arcStart4 v128)
    (local $arcLen4 v128)
    (local $axRel4 v128)
    (local $ayRel4 v128)
    (local $bxRel4 v128)
    (local $byRel4 v128)
    (local $ang4 v128)
    (local $rel4 v128)
    (local $ex4 v128)
    (local $ey4 v128)
    (local $endDist4 v128)
    (local $arcDist4 v128)
    (local $q0 v128)
    (local $q1 v128)
    (local $q2 v128)
    (local $q3 v128)

    (local.set $one4 (f32x4.splat (f32.const 1.0)))
    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $pad4 (f32x4.splat (f32.const 0.032)))
    (local.set $tau4 (f32x4.splat (f32.const 6.2831855)))
    (local.set $uStep4 (f32x4.splat (f32.const 0.03125))) ;; 4 / 128
    (local.set $uLaneOff4 (v128.const f32x4 0.00390625 0.01171875 0.01953125 0.02734375)) ;; (0.5, 1.5, 2.5, 3.5) / 128

    (local.set $idx (i32.const 0))
    (loop $cellLoop
      (local.set $cellOutBase
        (i32.add
          (i32.const 65536)
          (i32.add
            (i32.mul (i32.mul (i32.div_u (local.get $idx) (i32.const 6)) (i32.const 128)) (i32.const 768))
            (i32.mul (i32.rem_u (local.get $idx) (i32.const 6)) (i32.const 128))
          )
        )
      )
      (local.set $count (i32.load (i32.add (i32.const 96) (i32.shl (local.get $idx) (i32.const 2)))))
      (if (i32.le_s (local.get $count) (i32.const 0))
        (then
          ;; Empty concept cell: zero 128x128 bytes in OUT_ATLAS (8 * 16 B per row)
          (local.set $y (i32.const 0))
          (loop $zeroCellY
            (local.set $dst (i32.add (local.get $cellOutBase) (i32.mul (local.get $y) (i32.const 768))))
            (local.set $pEnd (i32.add (local.get $dst) (i32.const 128)))
            (loop $zeroCellX
              (v128.store (local.get $dst) (v128.const i32x4 0 0 0 0))
              (local.set $dst (i32.add (local.get $dst) (i32.const 16)))
              (br_if $zeroCellX (i32.lt_u (local.get $dst) (local.get $pEnd)))
            )
            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br_if $zeroCellY (i32.lt_u (local.get $y) (i32.const 128)))
          )
        )
        (else
          ;; Non-empty cell: reset CELL_SDF (458752..524288) to 1.0 in 16 B chunks
          (local.set $p (i32.const 458752))
          (loop $initSdfLoop
            (v128.store (local.get $p) (local.get $one4))
            (local.set $p (i32.add (local.get $p) (i32.const 16)))
            (br_if $initSdfLoop (i32.lt_u (local.get $p) (i32.const 524288)))
          )

          (local.set $sBase (i32.load (i32.shl (local.get $idx) (i32.const 2))))
          (local.set $sEnd (i32.add (local.get $sBase) (i32.mul (local.get $count) (i32.const 80))))
          (local.set $sPtr (local.get $sBase))

          ;; Outer loop over strokes: compute tight pixel AABB and rasterize 4 horizontal texels per step
          (loop $strokeLoop
            (local.set $kind (f64.load (local.get $sPtr)))
            (local.set $doDot (i32.const 0))

            (if (f64.eq (local.get $kind) (f64.const 0))
              (then
                (local.set $cx (f32.demote_f64 (f64.load offset=8 (local.get $sPtr))))
                (local.set $cy (f32.demote_f64 (f64.load offset=16 (local.get $sPtr))))
                (local.set $r (f32.demote_f64 (f64.load offset=24 (local.get $sPtr))))
                (local.set $margin (f32.add (local.get $r) (f32.const 0.067)))
                (local.set $minX (f32.sub (local.get $cx) (local.get $margin)))
                (local.set $maxX (f32.add (local.get $cx) (local.get $margin)))
                (local.set $minY (f32.sub (local.get $cy) (local.get $margin)))
                (local.set $maxY (f32.add (local.get $cy) (local.get $margin)))
                (local.set $doDot (i32.const 1))
              )
              (else
                (if (f64.eq (local.get $kind) (f64.const 1))
                  (then
                    (local.set $cx (f32.demote_f64 (f64.load offset=8 (local.get $sPtr))))
                    (local.set $cy (f32.demote_f64 (f64.load offset=16 (local.get $sPtr))))
                    (local.set $vx (f32.demote_f64 (f64.load offset=24 (local.get $sPtr))))
                    (local.set $vy (f32.demote_f64 (f64.load offset=32 (local.get $sPtr))))
                    (local.set $minX (f32.sub (f32.min (local.get $cx) (f32.add (local.get $cx) (local.get $vx))) (f32.const 0.10)))
                    (local.set $maxX (f32.add (f32.max (local.get $cx) (f32.add (local.get $cx) (local.get $vx))) (f32.const 0.10)))
                    (local.set $minY (f32.sub (f32.min (local.get $cy) (f32.add (local.get $cy) (local.get $vy))) (f32.const 0.10)))
                    (local.set $maxY (f32.add (f32.max (local.get $cy) (f32.add (local.get $cy) (local.get $vy))) (f32.const 0.10)))
                    (if (f64.le (f64.load offset=40 (local.get $sPtr)) (f64.const 1e-10))
                      (then
                        ;; Degenerate zero-length line == dot with radius 0.032
                        (local.set $r (f32.const 0.032))
                        (local.set $doDot (i32.const 1))
                      )
                    )
                  )
                  (else
                    ;; Arc AABB [cx - (r + 0.10), cx + (r + 0.10)]
                    (local.set $cx (f32.demote_f64 (f64.load offset=8 (local.get $sPtr))))
                    (local.set $cy (f32.demote_f64 (f64.load offset=16 (local.get $sPtr))))
                    (local.set $r (f32.demote_f64 (f64.load offset=24 (local.get $sPtr))))
                    (local.set $margin (f32.add (local.get $r) (f32.const 0.10)))
                    (local.set $minX (f32.sub (local.get $cx) (local.get $margin)))
                    (local.set $maxX (f32.add (local.get $cx) (local.get $margin)))
                    (local.set $minY (f32.sub (local.get $cy) (local.get $margin)))
                    (local.set $maxY (f32.add (local.get $cy) (local.get $margin)))
                  )
                )
              )
            )

            ;; Compute clipped integer pixel AABB [x0..x1] x [y0..y1] in [0..127]
            (local.set $lo (i32.sub (i32.trunc_sat_f32_s (f32.floor (f32.mul (local.get $minX) (f32.const 128.0)))) (i32.const 1)))
            (local.set $hi (i32.add (i32.trunc_sat_f32_s (f32.floor (f32.mul (local.get $maxX) (f32.const 128.0)))) (i32.const 1)))
            (if (i32.and (i32.ge_s (local.get $hi) (i32.const 0)) (i32.le_s (local.get $lo) (i32.const 127)))
              (then
                (local.set $x0 (select (i32.const 0) (local.get $lo) (i32.lt_s (local.get $lo) (i32.const 0))))
                (local.set $x1 (select (i32.const 127) (local.get $hi) (i32.gt_s (local.get $hi) (i32.const 127))))
                (local.set $lo (i32.sub (i32.trunc_sat_f32_s (f32.floor (f32.mul (local.get $minY) (f32.const 128.0)))) (i32.const 1)))
                (local.set $hi (i32.add (i32.trunc_sat_f32_s (f32.floor (f32.mul (local.get $maxY) (f32.const 128.0)))) (i32.const 1)))
                (if
                  (i32.and
                    (i32.le_s (local.get $x0) (local.get $x1))
                    (i32.and (i32.ge_s (local.get $hi) (i32.const 0)) (i32.le_s (local.get $lo) (i32.const 127)))
                  )
                  (then
                    (local.set $y0 (select (i32.const 0) (local.get $lo) (i32.lt_s (local.get $lo) (i32.const 0))))
                    (local.set $y1 (select (i32.const 127) (local.get $hi) (i32.gt_s (local.get $hi) (i32.const 127))))
                    (if (i32.le_s (local.get $y0) (local.get $y1))
                      (then
                        ;; Align [ax0..ax1] to 4-texel boundaries inside [0..127]
                        (local.set $ax0 (i32.and (local.get $x0) (i32.const -4)))
                        (local.set $ax1 (i32.or (local.get $x1) (i32.const 3)))
                        (local.set $uBase4
                          (f32x4.add
                            (f32x4.splat (f32.mul (f32.convert_i32_s (local.get $ax0)) (f32.const 0.0078125)))
                            (local.get $uLaneOff4)
                          )
                        )
                        (local.set $dxStart4 (f32x4.sub (local.get $uBase4) (f32x4.splat (local.get $cx))))

                        (if (local.get $doDot)
                          (then
                            ;; Dot & degenerate zero-length line: 4 horizontal texels via f32x4
                            (local.set $r4 (f32x4.splat (local.get $r)))
                            (local.set $y (local.get $y0))
                            (loop $dotY
                              (local.set $dy (f32.sub (f32.mul (f32.add (f32.convert_i32_s (local.get $y)) (f32.const 0.5)) (f32.const 0.0078125)) (local.get $cy)))
                              (local.set $dy2_4 (f32x4.splat (f32.mul (local.get $dy) (local.get $dy))))
                              (local.set $rowByteOff (i32.add (i32.const 458752) (i32.shl (local.get $y) (i32.const 9))))
                              (local.set $p (i32.add (local.get $rowByteOff) (i32.shl (local.get $ax0) (i32.const 2))))
                              (local.set $pEnd (i32.add (local.get $rowByteOff) (i32.shl (i32.add (local.get $ax1) (i32.const 1)) (i32.const 2))))
                              (local.set $dx4 (local.get $dxStart4))
                              (loop $dotX
                                (local.set $d4
                                  (f32x4.sub
                                    (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $dx4) (local.get $dx4)) (local.get $dy2_4)))
                                    (local.get $r4)
                                  )
                                )
                                (v128.store (local.get $p) (f32x4.min (v128.load (local.get $p)) (local.get $d4)))
                                (local.set $dx4 (f32x4.add (local.get $dx4) (local.get $uStep4)))
                                (local.set $p (i32.add (local.get $p) (i32.const 16)))
                                (br_if $dotX (i32.lt_u (local.get $p) (local.get $pEnd)))
                              )
                              (local.set $y (i32.add (local.get $y) (i32.const 1)))
                              (br_if $dotY (i32.le_s (local.get $y) (local.get $y1)))
                            )
                          )
                          (else
                            (if (f64.eq (local.get $kind) (f64.const 1))
                              (then
                                ;; Non-degenerate line segment: branchless 4-lane f32x4 projection + clamp + dist
                                (local.set $vx4 (f32x4.splat (local.get $vx)))
                                (local.set $vy4 (f32x4.splat (local.get $vy)))
                                (local.set $invLenSq (f32.demote_f64 (f64.load offset=48 (local.get $sPtr))))
                                (local.set $inv4 (f32x4.splat (local.get $invLenSq)))
                                (local.set $y (local.get $y0))
                                (loop $lineY
                                  (local.set $dy (f32.sub (f32.mul (f32.add (f32.convert_i32_s (local.get $y)) (f32.const 0.5)) (f32.const 0.0078125)) (local.get $cy)))
                                  (local.set $dy4 (f32x4.splat (local.get $dy)))
                                  (local.set $dy2_4 (f32x4.splat (f32.mul (local.get $dy) (local.get $vy)))) ;; reused as dy * vy
                                  (local.set $rowByteOff (i32.add (i32.const 458752) (i32.shl (local.get $y) (i32.const 9))))
                                  (local.set $p (i32.add (local.get $rowByteOff) (i32.shl (local.get $ax0) (i32.const 2))))
                                  (local.set $pEnd (i32.add (local.get $rowByteOff) (i32.shl (i32.add (local.get $ax1) (i32.const 1)) (i32.const 2))))
                                  (local.set $dx4 (local.get $dxStart4))
                                  (loop $lineX
                                    (local.set $t4
                                      (f32x4.min
                                        (local.get $one4)
                                        (f32x4.max
                                          (local.get $zero4)
                                          (f32x4.mul
                                            (f32x4.add (f32x4.mul (local.get $dx4) (local.get $vx4)) (local.get $dy2_4))
                                            (local.get $inv4)
                                          )
                                        )
                                      )
                                    )
                                    (local.set $rx4 (f32x4.sub (local.get $dx4) (f32x4.mul (local.get $vx4) (local.get $t4))))
                                    (local.set $ry4 (f32x4.sub (local.get $dy4) (f32x4.mul (local.get $vy4) (local.get $t4))))
                                    (local.set $d4
                                      (f32x4.sub
                                        (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $rx4) (local.get $rx4)) (f32x4.mul (local.get $ry4) (local.get $ry4))))
                                        (local.get $pad4)
                                      )
                                    )
                                    (v128.store (local.get $p) (f32x4.min (v128.load (local.get $p)) (local.get $d4)))
                                    (local.set $dx4 (f32x4.add (local.get $dx4) (local.get $uStep4)))
                                    (local.set $p (i32.add (local.get $p) (i32.const 16)))
                                    (br_if $lineX (i32.lt_u (local.get $p) (local.get $pEnd)))
                                  )
                                  (local.set $y (i32.add (local.get $y) (i32.const 1)))
                                  (br_if $lineY (i32.le_s (local.get $y) (local.get $y1)))
                                )
                              )
                              (else
                                ;; Arc: annular quad reject + full-circle or partial-arc f32x4 atan2 & endpoints
                                (local.set $r4 (f32x4.splat (local.get $r)))
                                (local.set $rMax2 (f32x4.splat (f32.mul (local.get $margin) (local.get $margin))))
                                (local.set $dy (f32.sub (local.get $r) (f32.const 0.10)))
                                (local.set $hasInnerRing (f32.gt (local.get $dy) (f32.const 0.0)))
                                (local.set $rMin2 (f32x4.splat (f32.mul (local.get $dy) (local.get $dy))))
                                (local.set $arcLen (f32.demote_f64 (f64.load offset=40 (local.get $sPtr))))
                                (if (f32.ge (local.get $arcLen) (f32.const 0.0))
                                  (then
                                    (local.set $arcStart4 (f32x4.splat (f32.demote_f64 (f64.load offset=32 (local.get $sPtr)))))
                                    (local.set $arcLen4 (f32x4.splat (local.get $arcLen)))
                                    (local.set $axRel4 (f32x4.splat (f32.sub (f32.demote_f64 (f64.load offset=48 (local.get $sPtr))) (local.get $cx))))
                                    (local.set $ayRel4 (f32x4.splat (f32.sub (f32.demote_f64 (f64.load offset=56 (local.get $sPtr))) (local.get $cy))))
                                    (local.set $bxRel4 (f32x4.splat (f32.sub (f32.demote_f64 (f64.load offset=64 (local.get $sPtr))) (local.get $cx))))
                                    (local.set $byRel4 (f32x4.splat (f32.sub (f32.demote_f64 (f64.load offset=72 (local.get $sPtr))) (local.get $cy))))
                                  )
                                )
                                (local.set $y (local.get $y0))
                                (loop $arcY
                                  (local.set $dy (f32.sub (f32.mul (f32.add (f32.convert_i32_s (local.get $y)) (f32.const 0.5)) (f32.const 0.0078125)) (local.get $cy)))
                                  (local.set $dy4 (f32x4.splat (local.get $dy)))
                                  (local.set $dy2_4 (f32x4.splat (f32.mul (local.get $dy) (local.get $dy))))
                                  (local.set $rowByteOff (i32.add (i32.const 458752) (i32.shl (local.get $y) (i32.const 9))))
                                  (local.set $p (i32.add (local.get $rowByteOff) (i32.shl (local.get $ax0) (i32.const 2))))
                                  (local.set $pEnd (i32.add (local.get $rowByteOff) (i32.shl (i32.add (local.get $ax1) (i32.const 1)) (i32.const 2))))
                                  (local.set $dx4 (local.get $dxStart4))
                                  (loop $arcX
                                    (local.set $d2a (f32x4.add (f32x4.mul (local.get $dx4) (local.get $dx4)) (local.get $dy2_4)))
                                    (local.set $inRing (f32x4.le (local.get $d2a) (local.get $rMax2)))
                                    (if (local.get $hasInnerRing)
                                      (then
                                        (local.set $inRing
                                          (v128.and (local.get $inRing) (f32x4.ge (local.get $d2a) (local.get $rMin2)))
                                        )
                                      )
                                    )
                                    (if (v128.any_true (local.get $inRing))
                                      (then
                                        (local.set $arcDist4 (f32x4.abs (f32x4.sub (f32x4.sqrt (local.get $d2a)) (local.get $r4))))
                                        (if (f32.lt (local.get $arcLen) (f32.const 0.0))
                                          (then
                                            (local.set $d4 (f32x4.sub (local.get $arcDist4) (local.get $pad4)))
                                          )
                                          (else
                                            (local.set $ang4 (call $atan2_4 (local.get $dy4) (local.get $dx4)))
                                            (local.set $ang4
                                              (v128.bitselect
                                                (f32x4.add (local.get $ang4) (local.get $tau4))
                                                (local.get $ang4)
                                                (f32x4.lt (local.get $ang4) (local.get $zero4))
                                              )
                                            )
                                            (local.set $rel4 (f32x4.sub (local.get $ang4) (local.get $arcStart4)))
                                            (local.set $rel4
                                              (v128.bitselect
                                                (f32x4.add (local.get $rel4) (local.get $tau4))
                                                (local.get $rel4)
                                                (f32x4.lt (local.get $rel4) (local.get $zero4))
                                              )
                                            )
                                            (local.set $ex4 (f32x4.sub (local.get $dx4) (local.get $axRel4)))
                                            (local.set $ey4 (f32x4.sub (local.get $dy4) (local.get $ayRel4)))
                                            (local.set $rx4 (f32x4.add (f32x4.mul (local.get $ex4) (local.get $ex4)) (f32x4.mul (local.get $ey4) (local.get $ey4))))
                                            (local.set $ex4 (f32x4.sub (local.get $dx4) (local.get $bxRel4)))
                                            (local.set $ey4 (f32x4.sub (local.get $dy4) (local.get $byRel4)))
                                            (local.set $ry4 (f32x4.add (f32x4.mul (local.get $ex4) (local.get $ex4)) (f32x4.mul (local.get $ey4) (local.get $ey4))))
                                            (local.set $endDist4 (f32x4.sqrt (f32x4.min (local.get $rx4) (local.get $ry4))))
                                            (local.set $d4
                                              (f32x4.sub
                                                (v128.bitselect
                                                  (local.get $arcDist4)
                                                  (local.get $endDist4)
                                                  (f32x4.le (local.get $rel4) (local.get $arcLen4))
                                                )
                                                (local.get $pad4)
                                              )
                                            )
                                          )
                                        )
                                        (local.set $d4 (v128.bitselect (local.get $d4) (local.get $one4) (local.get $inRing)))
                                        (v128.store (local.get $p) (f32x4.min (v128.load (local.get $p)) (local.get $d4)))
                                      )
                                    )
                                    (local.set $dx4 (f32x4.add (local.get $dx4) (local.get $uStep4)))
                                    (local.set $p (i32.add (local.get $p) (i32.const 16)))
                                    (br_if $arcX (i32.lt_u (local.get $p) (local.get $pEnd)))
                                  )
                                  (local.set $y (i32.add (local.get $y) (i32.const 1)))
                                  (br_if $arcY (i32.le_s (local.get $y) (local.get $y1)))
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
            )

            (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 80)))
            (br_if $strokeLoop (i32.lt_u (local.get $sPtr) (local.get $sEnd)))
          )

          ;; Quantize CELL_SDF (128x128 f32) -> OUT_ATLAS (128x128 u8), 16 texels per v128.store
          (local.set $y (i32.const 0))
          (loop $quantY
            (local.set $p (i32.add (i32.const 458752) (i32.shl (local.get $y) (i32.const 9))))
            (local.set $pEnd (i32.add (local.get $p) (i32.const 512)))
            (local.set $dst (i32.add (local.get $cellOutBase) (i32.mul (local.get $y) (i32.const 768))))
            (loop $quantX
              (local.set $q0 (call $quantize4 (v128.load offset=0 (local.get $p))))
              (local.set $q1 (call $quantize4 (v128.load offset=16 (local.get $p))))
              (local.set $q2 (call $quantize4 (v128.load offset=32 (local.get $p))))
              (local.set $q3 (call $quantize4 (v128.load offset=48 (local.get $p))))
              (v128.store
                (local.get $dst)
                (i8x16.narrow_i16x8_u
                  (i16x8.narrow_i32x4_u (local.get $q0) (local.get $q1))
                  (i16x8.narrow_i32x4_u (local.get $q2) (local.get $q3))
                )
              )
              (local.set $p (i32.add (local.get $p) (i32.const 64)))
              (local.set $dst (i32.add (local.get $dst) (i32.const 16)))
              (br_if $quantX (i32.lt_u (local.get $p) (local.get $pEnd)))
            )
            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br_if $quantY (i32.lt_u (local.get $y) (i32.const 128)))
          )
        )
      )

      (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
      (br_if $cellLoop (i32.lt_u (local.get $idx) (i32.const 24)))
    )
  )
)

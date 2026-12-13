;; Zero-import bounded v128 SIMD geometry kernel for packages/render/src/models/mesh-ops/.
;; Computes triangle face normals, area vectors, optional outward CW orientation
;; (frontFace: 'cw'), CSR vertex-triangle adjacency, and crease-angle smooth normals.
;; Bounded growable linear memory: 4 pages (256 KiB) initial, 256 pages (16 MiB) max.
;; Strictly <= 4,096 bytes for synchronous compilation on any thread.
(module
  (memory (export "memory") 4 256)

  ;; Dot product of first 3 lanes assuming lane 3 of both inputs is 0.0 (or pre-masked).
  (func $dot3 (param $a v128) (param $b v128) (result f32)
    (local $p v128)
    (local.set $p (f32x4.mul (local.get $a) (local.get $b)))
    (local.set $p (f32x4.add (local.get $p) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $p) (local.get $p))))
    (f32x4.extract_lane 0
      (f32x4.add (local.get $p) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $p) (local.get $p))))
  )

  ;; Squared Euclidean length splatted into all 4 lanes (lane 3 of $v must be 0.0).
  (func $len_sq_v4 (param $v v128) (result v128)
    (local $p v128)
    (local.set $p (f32x4.mul (local.get $v) (local.get $v)))
    (local.set $p (f32x4.add (local.get $p) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $p) (local.get $p))))
    (f32x4.add (local.get $p) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $p) (local.get $p)))
  )

  ;; Pass 1: computes unit face normal [fnx, fny, fnz, 0] and area vector [anx, any, anz, 0]
  ;; (32 B/tri at $triDataPtr), with optional in-place outward CW flip on $idxPtr:
  ;;   $orientMode 0 = keep indices as-is
  ;;   $orientMode 1 = orient away from centroid ($cx, $cy, $cz)
  ;;   $orientMode 2 = orient along per-triangle hint array at $hintPtr (12 B/tri + 4 B pad)
  ;; Note: $posPtr (12 B/vert) and $hintPtr (12 B/tri) must have >= 4 bytes trailing pad.
  ;; Returns count of flipped triangles.
  (func (export "compute_tri_faces_simd")
    (param $triCount i32)
    (param $posPtr i32)
    (param $idxPtr i32)
    (param $triDataPtr i32)
    (param $orientMode i32)
    (param $hintPtr i32)
    (param $cx f32)
    (param $cy f32)
    (param $cz f32)
    (result i32)
    (local $ti i32)
    (local $flipped i32)
    (local $iOff i32)
    (local $tOff i32)
    (local $i0 i32)
    (local $i1 i32)
    (local $i2 i32)
    (local $p0 v128)
    (local $p1 v128)
    (local $p2 v128)
    (local $e1 v128)
    (local $e2 v128)
    (local $cross v128)
    (local $hint v128)
    (local $lenVec v128)
    (local $len f32)
    (local $maskXYZ v128)
    (local $vZero v128)
    (local $vThird v128)
    (local $cVec v128)

    (local.set $maskXYZ (v128.const i32x4 -1 -1 -1 0))
    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $vThird (v128.const f32x4 0.33333334 0.33333334 0.33333334 0.0))
    (local.set $cVec
      (f32x4.replace_lane 2
        (f32x4.replace_lane 1
          (f32x4.replace_lane 0 (local.get $vZero) (local.get $cx))
          (local.get $cy))
        (local.get $cz)))

    (local.set $ti (i32.const 0))
    (local.set $flipped (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $ti) (local.get $triCount)))
        (local.set $iOff (i32.add (local.get $idxPtr) (i32.mul (local.get $ti) (i32.const 12))))
        (local.set $tOff (i32.add (local.get $triDataPtr) (i32.shl (local.get $ti) (i32.const 5))))

        (local.set $i0 (i32.load (local.get $iOff)))
        (local.set $i1 (i32.load offset=4 (local.get $iOff)))
        (local.set $i2 (i32.load offset=8 (local.get $iOff)))

        (local.set $p0 (v128.load align=4 (i32.add (local.get $posPtr) (i32.mul (local.get $i0) (i32.const 12)))))
        (local.set $p1 (v128.load align=4 (i32.add (local.get $posPtr) (i32.mul (local.get $i1) (i32.const 12)))))
        (local.set $p2 (v128.load align=4 (i32.add (local.get $posPtr) (i32.mul (local.get $i2) (i32.const 12)))))

        (local.set $e1 (f32x4.sub (local.get $p1) (local.get $p0)))
        (local.set $e2 (f32x4.sub (local.get $p2) (local.get $p0)))

        ;; cross = (e1.yzx * e2.zxy - e1.zxy * e2.yzx) masked to XYZ
        (local.set $cross
          (v128.and
            (local.get $maskXYZ)
            (f32x4.sub
              (f32x4.mul
                (i8x16.shuffle 4 5 6 7 8 9 10 11 0 1 2 3 12 13 14 15 (local.get $e1) (local.get $e1))
                (i8x16.shuffle 8 9 10 11 0 1 2 3 4 5 6 7 12 13 14 15 (local.get $e2) (local.get $e2)))
              (f32x4.mul
                (i8x16.shuffle 8 9 10 11 0 1 2 3 4 5 6 7 12 13 14 15 (local.get $e1) (local.get $e1))
                (i8x16.shuffle 4 5 6 7 8 9 10 11 0 1 2 3 12 13 14 15 (local.get $e2) (local.get $e2))))))

        (if (local.get $orientMode)
          (then
            (if (i32.eq (local.get $orientMode) (i32.const 1))
              (then
                (local.set $hint
                  (v128.and
                    (local.get $maskXYZ)
                    (f32x4.sub
                      (f32x4.mul
                        (f32x4.add (f32x4.add (local.get $p0) (local.get $p1)) (local.get $p2))
                        (local.get $vThird))
                      (local.get $cVec))))
              )
              (else
                (local.set $hint
                  (v128.and
                    (local.get $maskXYZ)
                    (v128.load align=4
                      (i32.add (local.get $hintPtr) (i32.mul (local.get $ti) (i32.const 12))))))
              )
            )
            (if (f32.lt (call $dot3 (local.get $cross) (local.get $hint)) (f32.const 0.0))
              (then
                (i32.store offset=4 (local.get $iOff) (local.get $i2))
                (i32.store offset=8 (local.get $iOff) (local.get $i1))
                (local.set $cross (f32x4.neg (local.get $cross)))
                (local.set $flipped (i32.add (local.get $flipped) (i32.const 1)))
              )
            )
          )
        )

        (local.set $lenVec (f32x4.sqrt (call $len_sq_v4 (local.get $cross))))
        (local.set $len (f32x4.extract_lane 0 (local.get $lenVec)))
        (if (f32.gt (local.get $len) (f32.const 1e-10))
          (then
            (v128.store (local.get $tOff) (f32x4.div (local.get $cross) (local.get $lenVec)))
            (v128.store offset=16 (local.get $tOff) (local.get $cross))
          )
          (else
            (v128.store (local.get $tOff) (local.get $vZero))
            (v128.store offset=16 (local.get $tOff) (local.get $vZero))
          )
        )

        (local.set $ti (i32.add (local.get $ti) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $flipped)
  )

  ;; Builds vertex -> incident-triangle CSR adjacency inside WASM memory.
  ;; Returns total adjacency entries (`triCount * 3`).
  (func (export "build_csr")
    (param $vertCount i32)
    (param $triCount i32)
    (param $idxPtr i32)
    (param $countsPtr i32)
    (param $offsetsPtr i32)
    (param $cursorPtr i32)
    (param $adjPtr i32)
    (result i32)
    (local $i i32)
    (local $ti i32)
    (local $off i32)
    (local $v i32)
    (local $pos i32)
    (local $nCorners i32)

    (memory.fill (local.get $countsPtr) (i32.const 0) (i32.shl (local.get $vertCount) (i32.const 2)))
    (local.set $nCorners (i32.mul (local.get $triCount) (i32.const 3)))

    ;; Count corner appearances per vertex
    (local.set $i (i32.const 0))
    (block $cDone
      (loop $cLoop
        (br_if $cDone (i32.ge_u (local.get $i) (local.get $nCorners)))
        (local.set $v (i32.load (i32.add (local.get $idxPtr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $pos (i32.add (local.get $countsPtr) (i32.shl (local.get $v) (i32.const 2))))
        (i32.store (local.get $pos) (i32.add (i32.load (local.get $pos)) (i32.const 1)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $cLoop)
      )
    )

    ;; Prefix sum offsets & initialize cursors
    (local.set $off (i32.const 0))
    (local.set $i (i32.const 0))
    (block $pDone
      (loop $pLoop
        (br_if $pDone (i32.ge_u (local.get $i) (local.get $vertCount)))
        (local.set $pos (i32.shl (local.get $i) (i32.const 2)))
        (i32.store (i32.add (local.get $offsetsPtr) (local.get $pos)) (local.get $off))
        (i32.store (i32.add (local.get $cursorPtr) (local.get $pos)) (local.get $off))
        (local.set $off (i32.add (local.get $off) (i32.load (i32.add (local.get $countsPtr) (local.get $pos)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pLoop)
      )
    )
    (i32.store (i32.add (local.get $offsetsPtr) (i32.shl (local.get $vertCount) (i32.const 2))) (local.get $off))

    ;; Scatter triangle indices into CSR adjacency array
    (local.set $ti (i32.const 0))
    (local.set $i (i32.const 0))
    (block $sDone
      (loop $sLoop
        (br_if $sDone (i32.ge_u (local.get $i) (local.get $nCorners)))
        (local.set $v (i32.load (i32.add (local.get $idxPtr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $pos (i32.add (local.get $cursorPtr) (i32.shl (local.get $v) (i32.const 2))))
        (local.set $ti (i32.div_u (local.get $i) (i32.const 3)))
        (i32.store (i32.add (local.get $adjPtr) (i32.shl (i32.load (local.get $pos)) (i32.const 2))) (local.get $ti))
        (i32.store (local.get $pos) (i32.add (i32.load (local.get $pos)) (i32.const 1)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sLoop)
      )
    )

    (local.get $off)
  )

  ;; Pass 2: accumulates area-weighted crease-filtered smooth normals per triangle corner
  ;; using v128 f32x4 vector ops, writing dense 3*f32 (12 B) unit normals per corner.
  (func (export "accumulate_crease_normals_simd")
    (param $triCount i32)
    (param $idxPtr i32)
    (param $offsetsPtr i32)
    (param $adjPtr i32)
    (param $triDataPtr i32)
    (param $creaseCos f32)
    (param $outCornerNormPtr i32)
    (local $ti i32)
    (local $c i32)
    (local $cornerIdx i32)
    (local $v i32)
    (local $p i32)
    (local $end i32)
    (local $adjTri i32)
    (local $adjBase i32)
    (local $outOff i32)
    (local $tDegenerate i32)
    (local $tn v128)
    (local $adjN v128)
    (local $sum v128)
    (local $outVec v128)
    (local $lenVec v128)
    (local $len f32)
    (local $vZero v128)
    (local $vFallbackZ v128)

    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $vFallbackZ (v128.const f32x4 0.0 0.0 1.0 0.0))

    (local.set $ti (i32.const 0))
    (block $tDone
      (loop $tLoop
        (br_if $tDone (i32.ge_u (local.get $ti) (local.get $triCount)))
        (local.set $tn (v128.load (i32.add (local.get $triDataPtr) (i32.shl (local.get $ti) (i32.const 5)))))
        (local.set $tDegenerate (f32.le (call $dot3 (local.get $tn) (local.get $tn)) (f32.const 1e-12)))

        (local.set $c (i32.const 0))
        (block $cDone
          (loop $cLoop
            (br_if $cDone (i32.ge_u (local.get $c) (i32.const 3)))
            (local.set $cornerIdx (i32.add (i32.mul (local.get $ti) (i32.const 3)) (local.get $c)))
            (local.set $outOff (i32.add (local.get $outCornerNormPtr) (i32.mul (local.get $cornerIdx) (i32.const 12))))

            (if (local.get $tDegenerate)
              (then
                (local.set $outVec (local.get $vFallbackZ))
              )
              (else
                (local.set $v (i32.load (i32.add (local.get $idxPtr) (i32.shl (local.get $cornerIdx) (i32.const 2)))))
                (local.set $p (i32.load (i32.add (local.get $offsetsPtr) (i32.shl (local.get $v) (i32.const 2)))))
                (local.set $end (i32.load (i32.add (local.get $offsetsPtr) (i32.shl (i32.add (local.get $v) (i32.const 1)) (i32.const 2)))))
                (local.set $sum (local.get $vZero))

                (block $nDone
                  (loop $nLoop
                    (br_if $nDone (i32.ge_u (local.get $p) (local.get $end)))
                    (local.set $adjTri (i32.load (i32.add (local.get $adjPtr) (i32.shl (local.get $p) (i32.const 2)))))
                    (local.set $adjBase (i32.add (local.get $triDataPtr) (i32.shl (local.get $adjTri) (i32.const 5))))
                    (local.set $adjN (v128.load (local.get $adjBase)))
                    (if (f32.ge (call $dot3 (local.get $tn) (local.get $adjN)) (local.get $creaseCos))
                      (then
                        (local.set $sum (f32x4.add (local.get $sum) (v128.load offset=16 (local.get $adjBase))))
                      )
                    )
                    (local.set $p (i32.add (local.get $p) (i32.const 1)))
                    (br $nLoop)
                  )
                )

                (local.set $lenVec (f32x4.sqrt (call $len_sq_v4 (local.get $sum))))
                (local.set $len (f32x4.extract_lane 0 (local.get $lenVec)))
                (if (f32.le (local.get $len) (f32.const 1e-10))
                  (then
                    (local.set $outVec (local.get $tn))
                  )
                  (else
                    (local.set $outVec (f32x4.div (local.get $sum) (local.get $lenVec)))
                    (if (f32.le (call $dot3 (local.get $outVec) (local.get $tn)) (f32.const 1e-4))
                      (then
                        (local.set $outVec (local.get $tn))
                      )
                    )
                  )
                )
              )
            )

            (f32.store (local.get $outOff) (f32x4.extract_lane 0 (local.get $outVec)))
            (f32.store offset=4 (local.get $outOff) (f32x4.extract_lane 1 (local.get $outVec)))
            (f32.store offset=8 (local.get $outOff) (f32x4.extract_lane 2 (local.get $outVec)))

            (local.set $c (i32.add (local.get $c) (i32.const 1)))
            (br $cLoop)
          )
        )

        (local.set $ti (i32.add (local.get $ti) (i32.const 1)))
        (br $tLoop)
      )
    )
  )
)

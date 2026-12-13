;; Zero-import bounded v128 SIMD kernel for Catmull-Clark subdivision, Loop subdivision,
;; and volume-preserving Taubin (lambda | mu) Laplacian smoothing in tools/models/src/sculpt/.
;; Vertex stride is 16 bytes [x, y, z, 0] for native f32x4 vector ops.
;; Bounded growable linear memory: 4 pages (256 KiB) initial, 256 pages (16 MiB) max.
(module
  (memory (export "memory") 4 256)

  ;; Runs alternating (lambda, mu) Taubin Laplacian smoothing passes entirely in WASM memory.
  ;; CSR adjacency: offsets[0..vertCount], adj[0..totalAdj].
  ;; lockPtr[v] != 0 pins vertex v (e.g., boundary or hard-locked vertex).
  ;; Ping-pongs between posAPtr and posBPtr so result ends in posAPtr after `iterations` pairs.
  (func (export "taubin_smooth_simd")
    (param $vertCount i32)
    (param $posAPtr i32)
    (param $posBPtr i32)
    (param $offsetsPtr i32)
    (param $adjPtr i32)
    (param $lockPtr i32)
    (param $iterations i32)
    (param $lambda f32)
    (param $mu f32)
    (local $it i32)
    (local $v i32)
    (local $p i32)
    (local $end i32)
    (local $deg i32)
    (local $adjV i32)
    (local $pv v128)
    (local $sum v128)
    (local $avg v128)
    (local $vLam v128)
    (local $vMu v128)
    (local $vMaskXYZ v128)
    (local $vZero v128)
    (local $vDeg v128)
    (local $src i32)
    (local $dst i32)
    (local $pass i32)
    (local $factor v128)

    (local.set $vMaskXYZ (v128.const i32x4 -1 -1 -1 0))
    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $vLam (f32x4.splat (local.get $lambda)))
    (local.set $vMu (f32x4.splat (local.get $mu)))

    (local.set $it (i32.const 0))
    (block $itDone
      (loop $itLoop
        (br_if $itDone (i32.ge_u (local.get $it) (local.get $iterations)))
        (local.set $pass (i32.const 0))
        (block $pDone
          (loop $pLoop
            (br_if $pDone (i32.ge_u (local.get $pass) (i32.const 2)))
            (if (i32.eqz (local.get $pass))
              (then
                (local.set $src (local.get $posAPtr))
                (local.set $dst (local.get $posBPtr))
                (local.set $factor (local.get $vLam))
              )
              (else
                (local.set $src (local.get $posBPtr))
                (local.set $dst (local.get $posAPtr))
                (local.set $factor (local.get $vMu))
              )
            )

            (local.set $v (i32.const 0))
            (block $vDone
              (loop $vLoop
                (br_if $vDone (i32.ge_u (local.get $v) (local.get $vertCount)))
                (local.set $pv (v128.load (i32.add (local.get $src) (i32.shl (local.get $v) (i32.const 4)))))

                (if (i32.load8_u (i32.add (local.get $lockPtr) (local.get $v)))
                  (then
                    (v128.store (i32.add (local.get $dst) (i32.shl (local.get $v) (i32.const 4))) (local.get $pv))
                  )
                  (else
                    (local.set $p (i32.load (i32.add (local.get $offsetsPtr) (i32.shl (local.get $v) (i32.const 2)))))
                    (local.set $end (i32.load (i32.add (local.get $offsetsPtr) (i32.shl (i32.add (local.get $v) (i32.const 1)) (i32.const 2)))))
                    (local.set $deg (i32.sub (local.get $end) (local.get $p)))
                    (if (i32.le_s (local.get $deg) (i32.const 0))
                      (then
                        (v128.store (i32.add (local.get $dst) (i32.shl (local.get $v) (i32.const 4))) (local.get $pv))
                      )
                      (else
                        (local.set $sum (local.get $vZero))
                        (block $nDone
                          (loop $nLoop
                            (br_if $nDone (i32.ge_u (local.get $p) (local.get $end)))
                            (local.set $adjV (i32.load (i32.add (local.get $adjPtr) (i32.shl (local.get $p) (i32.const 2)))))
                            (local.set $sum
                              (f32x4.add
                                (local.get $sum)
                                (v128.load (i32.add (local.get $src) (i32.shl (local.get $adjV) (i32.const 4))))))
                            (local.set $p (i32.add (local.get $p) (i32.const 1)))
                            (br $nLoop)
                          )
                        )
                        (local.set $vDeg (f32x4.splat (f32.convert_i32_u (local.get $deg))))
                        (local.set $avg (f32x4.div (local.get $sum) (local.get $vDeg)))
                        (v128.store
                          (i32.add (local.get $dst) (i32.shl (local.get $v) (i32.const 4)))
                          (v128.and
                            (local.get $vMaskXYZ)
                            (f32x4.add
                              (local.get $pv)
                              (f32x4.mul (f32x4.sub (local.get $avg) (local.get $pv)) (local.get $factor)))))
                      )
                    )
                  )
                )

                (local.set $v (i32.add (local.get $v) (i32.const 1)))
                (br $vLoop)
              )
            )

            (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
            (br $pLoop)
          )
        )
        (local.set $it (i32.add (local.get $it) (i32.const 1)))
        (br $itLoop)
      )
    )
  )

  ;; Catmull-Clark Pass 1: computes face points F[f] = avg(face vertices) in f32x4.
  ;; faceOffsetsPtr[f..f+1] indexes faceVertsPtr.
  (func (export "cc_face_points_simd")
    (param $faceCount i32)
    (param $posPtr i32)
    (param $faceOffsetsPtr i32)
    (param $faceVertsPtr i32)
    (param $outFacePtsPtr i32)
    (local $f i32)
    (local $p i32)
    (local $end i32)
    (local $n i32)
    (local $sum v128)
    (local $vMaskXYZ v128)
    (local $vZero v128)

    (local.set $vMaskXYZ (v128.const i32x4 -1 -1 -1 0))
    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $f (i32.const 0))
    (block $fDone
      (loop $fLoop
        (br_if $fDone (i32.ge_u (local.get $f) (local.get $faceCount)))
        (local.set $p (i32.load (i32.add (local.get $faceOffsetsPtr) (i32.shl (local.get $f) (i32.const 2)))))
        (local.set $end (i32.load (i32.add (local.get $faceOffsetsPtr) (i32.shl (i32.add (local.get $f) (i32.const 1)) (i32.const 2)))))
        (local.set $n (i32.sub (local.get $end) (local.get $p)))
        (local.set $sum (local.get $vZero))
        (block $vDone
          (loop $vLoop
            (br_if $vDone (i32.ge_u (local.get $p) (local.get $end)))
            (local.set $sum
              (f32x4.add
                (local.get $sum)
                (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load (i32.add (local.get $faceVertsPtr) (i32.shl (local.get $p) (i32.const 2)))) (i32.const 4))))))
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br $vLoop)
          )
        )
        (if (i32.gt_s (local.get $n) (i32.const 0))
          (then
            (v128.store
              (i32.add (local.get $outFacePtsPtr) (i32.shl (local.get $f) (i32.const 4)))
              (v128.and (local.get $vMaskXYZ) (f32x4.div (local.get $sum) (f32x4.splat (f32.convert_i32_u (local.get $n))))))
          )
          (else
            (v128.store (i32.add (local.get $outFacePtsPtr) (i32.shl (local.get $f) (i32.const 4))) (local.get $vZero))
          )
        )
        (local.set $f (i32.add (local.get $f) (i32.const 1)))
        (br $fLoop)
      )
    )
  )

  ;; Catmull-Clark Pass 2: computes edge points with semi-sharp Pixar crease blend.
  ;; edgeInfoPtr struct (20 B -> wait: aligned 16 B? Use 2 separate arrays:
  ;;   edgeIdxPtr: [v0, v1, f0, f1] (16 B/edge, f1 = -1 if boundary)
  ;;   edgeSharpPtr: f32 sharpness per edge (0 = smooth, >=1 = sharp))
  (func (export "cc_edge_points_simd")
    (param $edgeCount i32)
    (param $posPtr i32)
    (param $facePtsPtr i32)
    (param $edgeIdxPtr i32)
    (param $edgeSharpPtr i32)
    (param $outEdgePtsPtr i32)
    (local $e i32)
    (local $eo i32)
    (local $f1 i32)
    (local $v0 v128)
    (local $v1 v128)
    (local $sharpPt v128)
    (local $smoothPt v128)
    (local $w f32)
    (local $vw v128)
    (local $vHalf v128)
    (local $vQuarter v128)

    (local.set $vHalf (v128.const f32x4 0.5 0.5 0.5 0.0))
    (local.set $vQuarter (v128.const f32x4 0.25 0.25 0.25 0.0))

    (local.set $e (i32.const 0))
    (block $eDone
      (loop $eLoop
        (br_if $eDone (i32.ge_u (local.get $e) (local.get $edgeCount)))
        (local.set $eo (i32.add (local.get $edgeIdxPtr) (i32.shl (local.get $e) (i32.const 4))))
        (local.set $v0 (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load (local.get $eo)) (i32.const 4)))))
        (local.set $v1 (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=4 (local.get $eo)) (i32.const 4)))))
        (local.set $sharpPt (f32x4.mul (f32x4.add (local.get $v0) (local.get $v1)) (local.get $vHalf)))
        (local.set $f1 (i32.load offset=12 (local.get $eo)))
        (local.set $w (f32.load (i32.add (local.get $edgeSharpPtr) (i32.shl (local.get $e) (i32.const 2)))))

        (if (i32.or (i32.lt_s (local.get $f1) (i32.const 0)) (f32.ge (local.get $w) (f32.const 1.0)))
          (then
            (v128.store (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4))) (local.get $sharpPt))
          )
          (else
            (local.set $smoothPt
              (f32x4.mul
                (f32x4.add
                  (f32x4.add (local.get $v0) (local.get $v1))
                  (f32x4.add
                    (v128.load (i32.add (local.get $facePtsPtr) (i32.shl (i32.load offset=8 (local.get $eo)) (i32.const 4))))
                    (v128.load (i32.add (local.get $facePtsPtr) (i32.shl (local.get $f1) (i32.const 4))))))
                (local.get $vQuarter)))
            (if (f32.le (local.get $w) (f32.const 0.0))
              (then
                (v128.store (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4))) (local.get $smoothPt))
              )
              (else
                (local.set $vw (f32x4.splat (local.get $w)))
                (v128.store
                  (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4)))
                  (f32x4.add (local.get $smoothPt) (f32x4.mul (f32x4.sub (local.get $sharpPt) (local.get $smoothPt)) (local.get $vw))))
              )
            )
          )
        )
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
        (br $eLoop)
      )
    )
  )

  ;; Catmull-Clark Pass 3: updates vertex points using Pixar semi-sharp rules in f32x4.
  ;; vFaceOffPtr/vFaceAdjPtr: incident faces; vEdgeOffPtr/vEdgeAdjPtr: incident edges;
  ;; vRulePtr (16 B/vert): [ruleType (0=smooth,1=crease,2=corner), sharpBlend f32, sharpNbrA i32, sharpNbrB i32].
  (func (export "cc_vert_points_simd")
    (param $vertCount i32)
    (param $posPtr i32)
    (param $facePtsPtr i32)
    (param $vFaceOffPtr i32)
    (param $vFaceAdjPtr i32)
    (param $edgeIdxPtr i32)
    (param $vEdgeOffPtr i32)
    (param $vEdgeAdjPtr i32)
    (param $vRulePtr i32)
    (param $outVertPtsPtr i32)
    (local $v i32)
    (local $ro i32)
    (local $rule i32)
    (local $blend f32)
    (local $p i32)
    (local $end i32)
    (local $nFaces i32)
    (local $nEdges i32)
    (local $eo i32)
    (local $pv v128)
    (local $sumF v128)
    (local $sumR v128)
    (local $smoothPt v128)
    (local $creasePt v128)
    (local $vZero v128)
    (local $vHalf v128)
    (local $vMaskXYZ v128)
    (local $vN v128)

    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $vHalf (v128.const f32x4 0.5 0.5 0.5 0.0))
    (local.set $vMaskXYZ (v128.const i32x4 -1 -1 -1 0))

    (local.set $v (i32.const 0))
    (block $vDone
      (loop $vLoop
        (br_if $vDone (i32.ge_u (local.get $v) (local.get $vertCount)))
        (local.set $pv (v128.load (i32.add (local.get $posPtr) (i32.shl (local.get $v) (i32.const 4)))))
        (local.set $ro (i32.add (local.get $vRulePtr) (i32.shl (local.get $v) (i32.const 4))))
        (local.set $rule (i32.load (local.get $ro)))
        (local.set $blend (f32.load offset=4 (local.get $ro)))

        (if (i32.and (i32.eq (local.get $rule) (i32.const 2)) (f32.ge (local.get $blend) (f32.const 1.0)))
          (then
            (v128.store (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4))) (local.get $pv))
          )
          (else
            ;; Compute smooth Catmull-Clark point: (F + 2R + (n-3)V) / n
            (local.set $p (i32.load (i32.add (local.get $vFaceOffPtr) (i32.shl (local.get $v) (i32.const 2)))))
            (local.set $end (i32.load (i32.add (local.get $vFaceOffPtr) (i32.shl (i32.add (local.get $v) (i32.const 1)) (i32.const 2)))))
            (local.set $nFaces (i32.sub (local.get $end) (local.get $p)))
            (local.set $sumF (local.get $vZero))
            (block $fDone
              (loop $fLoop
                (br_if $fDone (i32.ge_u (local.get $p) (local.get $end)))
                (local.set $sumF
                  (f32x4.add (local.get $sumF)
                    (v128.load (i32.add (local.get $facePtsPtr) (i32.shl (i32.load (i32.add (local.get $vFaceAdjPtr) (i32.shl (local.get $p) (i32.const 2)))) (i32.const 4))))))
                (local.set $p (i32.add (local.get $p) (i32.const 1)))
                (br $fLoop)
              )
            )

            (local.set $p (i32.load (i32.add (local.get $vEdgeOffPtr) (i32.shl (local.get $v) (i32.const 2)))))
            (local.set $end (i32.load (i32.add (local.get $vEdgeOffPtr) (i32.shl (i32.add (local.get $v) (i32.const 1)) (i32.const 2)))))
            (local.set $nEdges (i32.sub (local.get $end) (local.get $p)))
            (local.set $sumR (local.get $vZero))
            (block $rDone
              (loop $rLoop
                (br_if $rDone (i32.ge_u (local.get $p) (local.get $end)))
                (local.set $eo (i32.add (local.get $edgeIdxPtr) (i32.shl (i32.load (i32.add (local.get $vEdgeAdjPtr) (i32.shl (local.get $p) (i32.const 2)))) (i32.const 4))))
                (local.set $sumR
                  (f32x4.add (local.get $sumR)
                    (f32x4.mul
                      (f32x4.add
                        (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load (local.get $eo)) (i32.const 4))))
                        (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=4 (local.get $eo)) (i32.const 4)))))
                      (local.get $vHalf))))
                (local.set $p (i32.add (local.get $p) (i32.const 1)))
                (br $rLoop)
              )
            )

            (if (i32.or (i32.le_s (local.get $nFaces) (i32.const 0)) (i32.ne (local.get $nFaces) (local.get $nEdges)))
              (then
                (local.set $smoothPt (local.get $pv))
              )
              (else
                (local.set $vN (f32x4.splat (f32.convert_i32_u (local.get $nFaces))))
                (local.set $smoothPt
                  (v128.and
                    (local.get $vMaskXYZ)
                    (f32x4.div
                      (f32x4.add
                        (f32x4.div (local.get $sumF) (local.get $vN))
                        (f32x4.add
                          (f32x4.mul (f32x4.div (local.get $sumR) (local.get $vN)) (v128.const f32x4 2.0 2.0 2.0 0.0))
                          (f32x4.mul (local.get $pv) (f32x4.splat (f32.convert_i32_s (i32.sub (local.get $nFaces) (i32.const 3)))))))
                      (local.get $vN))))
              )
            )

            (if (i32.eqz (local.get $rule))
              (then
                (v128.store (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4))) (local.get $smoothPt))
              )
              (else
                (if (i32.eq (local.get $rule) (i32.const 1))
                  (then
                    ;; Crease rule: 0.75 * V + 0.125 * (nbrA + nbrB)
                    (local.set $creasePt
                      (f32x4.add
                        (f32x4.mul (local.get $pv) (v128.const f32x4 0.75 0.75 0.75 0.0))
                        (f32x4.mul
                          (f32x4.add
                            (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=8 (local.get $ro)) (i32.const 4))))
                            (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=12 (local.get $ro)) (i32.const 4)))))
                          (v128.const f32x4 0.125 0.125 0.125 0.0))))
                  )
                  (else
                    (local.set $creasePt (local.get $pv))
                  )
                )
                (v128.store
                  (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4)))
                  (f32x4.add
                    (local.get $smoothPt)
                    (f32x4.mul (f32x4.sub (local.get $creasePt) (local.get $smoothPt)) (f32x4.splat (local.get $blend)))))
              )
            )
          )
        )

        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (br $vLoop)
      )
    )
  )

  ;; Loop Pass 1: odd edge vertices (0.375*(v0+v1) + 0.125*(opp0+opp1)) blended with 0.5*(v0+v1) by sharpness.
  ;; loopEdgePtr (16 B/edge): [v0, v1, opp0, opp1] (opp1 = -1 on boundary).
  (func (export "loop_edge_points_simd")
    (param $edgeCount i32)
    (param $posPtr i32)
    (param $loopEdgePtr i32)
    (param $edgeSharpPtr i32)
    (param $outEdgePtsPtr i32)
    (local $e i32)
    (local $eo i32)
    (local $opp1 i32)
    (local $v0 v128)
    (local $v1 v128)
    (local $sharpPt v128)
    (local $smoothPt v128)
    (local $w f32)

    (local.set $e (i32.const 0))
    (block $eDone
      (loop $eLoop
        (br_if $eDone (i32.ge_u (local.get $e) (local.get $edgeCount)))
        (local.set $eo (i32.add (local.get $loopEdgePtr) (i32.shl (local.get $e) (i32.const 4))))
        (local.set $v0 (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load (local.get $eo)) (i32.const 4)))))
        (local.set $v1 (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=4 (local.get $eo)) (i32.const 4)))))
        (local.set $sharpPt (f32x4.mul (f32x4.add (local.get $v0) (local.get $v1)) (v128.const f32x4 0.5 0.5 0.5 0.0)))
        (local.set $opp1 (i32.load offset=12 (local.get $eo)))
        (local.set $w (f32.load (i32.add (local.get $edgeSharpPtr) (i32.shl (local.get $e) (i32.const 2)))))

        (if (i32.or (i32.lt_s (local.get $opp1) (i32.const 0)) (f32.ge (local.get $w) (f32.const 1.0)))
          (then
            (v128.store (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4))) (local.get $sharpPt))
          )
          (else
            (local.set $smoothPt
              (f32x4.add
                (f32x4.mul (f32x4.add (local.get $v0) (local.get $v1)) (v128.const f32x4 0.375 0.375 0.375 0.0))
                (f32x4.mul
                  (f32x4.add
                    (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=8 (local.get $eo)) (i32.const 4))))
                    (v128.load (i32.add (local.get $posPtr) (i32.shl (local.get $opp1) (i32.const 4)))))
                  (v128.const f32x4 0.125 0.125 0.125 0.0))))
            (if (f32.le (local.get $w) (f32.const 0.0))
              (then
                (v128.store (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4))) (local.get $smoothPt))
              )
              (else
                (v128.store
                  (i32.add (local.get $outEdgePtsPtr) (i32.shl (local.get $e) (i32.const 4)))
                  (f32x4.add (local.get $smoothPt) (f32x4.mul (f32x4.sub (local.get $sharpPt) (local.get $smoothPt)) (f32x4.splat (local.get $w)))))
              )
            )
          )
        )
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
        (br $eLoop)
      )
    )
  )

  ;; Loop Pass 2: even vertex positions with precomputed valence beta LUT + crease/corner rules in f32x4.
  (func (export "loop_vert_points_simd")
    (param $vertCount i32)
    (param $posPtr i32)
    (param $nbrOffPtr i32)
    (param $nbrAdjPtr i32)
    (param $vRulePtr i32)
    (param $betaLutPtr i32)
    (param $betaLutLen i32)
    (param $outVertPtsPtr i32)
    (local $v i32)
    (local $ro i32)
    (local $rule i32)
    (local $blend f32)
    (local $p i32)
    (local $end i32)
    (local $n i32)
    (local $beta f32)
    (local $pv v128)
    (local $sum v128)
    (local $smoothPt v128)
    (local $creasePt v128)
    (local $vZero v128)

    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $v (i32.const 0))
    (block $vDone
      (loop $vLoop
        (br_if $vDone (i32.ge_u (local.get $v) (local.get $vertCount)))
        (local.set $pv (v128.load (i32.add (local.get $posPtr) (i32.shl (local.get $v) (i32.const 4)))))
        (local.set $ro (i32.add (local.get $vRulePtr) (i32.shl (local.get $v) (i32.const 4))))
        (local.set $rule (i32.load (local.get $ro)))
        (local.set $blend (f32.load offset=4 (local.get $ro)))

        (if (i32.and (i32.eq (local.get $rule) (i32.const 2)) (f32.ge (local.get $blend) (f32.const 1.0)))
          (then
            (v128.store (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4))) (local.get $pv))
          )
          (else
            (local.set $p (i32.load (i32.add (local.get $nbrOffPtr) (i32.shl (local.get $v) (i32.const 2)))))
            (local.set $end (i32.load (i32.add (local.get $nbrOffPtr) (i32.shl (i32.add (local.get $v) (i32.const 1)) (i32.const 2)))))
            (local.set $n (i32.sub (local.get $end) (local.get $p)))
            (if (i32.le_s (local.get $n) (i32.const 2))
              (then
                (local.set $smoothPt (local.get $pv))
              )
              (else
                (local.set $sum (local.get $vZero))
                (block $nDone
                  (loop $nLoop
                    (br_if $nDone (i32.ge_u (local.get $p) (local.get $end)))
                    (local.set $sum
                      (f32x4.add
                        (local.get $sum)
                        (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load (i32.add (local.get $nbrAdjPtr) (i32.shl (local.get $p) (i32.const 2)))) (i32.const 4))))))
                    (local.set $p (i32.add (local.get $p) (i32.const 1)))
                    (br $nLoop)
                  )
                )
                (local.set $beta
                  (f32.load
                    (i32.add
                      (local.get $betaLutPtr)
                      (i32.shl
                        (select (local.get $n) (i32.sub (local.get $betaLutLen) (i32.const 1)) (i32.lt_u (local.get $n) (local.get $betaLutLen)))
                        (i32.const 2)))))
                (local.set $smoothPt
                  (f32x4.add
                    (f32x4.mul (local.get $pv) (f32x4.splat (f32.sub (f32.const 1.0) (f32.mul (f32.convert_i32_u (local.get $n)) (local.get $beta)))))
                    (f32x4.mul (local.get $sum) (f32x4.splat (local.get $beta)))))
              )
            )

            (if (i32.eqz (local.get $rule))
              (then
                (v128.store (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4))) (local.get $smoothPt))
              )
              (else
                (if (i32.eq (local.get $rule) (i32.const 1))
                  (then
                    (local.set $creasePt
                      (f32x4.add
                        (f32x4.mul (local.get $pv) (v128.const f32x4 0.75 0.75 0.75 0.0))
                        (f32x4.mul
                          (f32x4.add
                            (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=8 (local.get $ro)) (i32.const 4))))
                            (v128.load (i32.add (local.get $posPtr) (i32.shl (i32.load offset=12 (local.get $ro)) (i32.const 4)))))
                          (v128.const f32x4 0.125 0.125 0.125 0.0))))
                  )
                  (else
                    (local.set $creasePt (local.get $pv))
                  )
                )
                (v128.store
                  (i32.add (local.get $outVertPtsPtr) (i32.shl (local.get $v) (i32.const 4)))
                  (f32x4.add
                    (local.get $smoothPt)
                    (f32x4.mul (f32x4.sub (local.get $creasePt) (local.get $smoothPt)) (f32x4.splat (local.get $blend)))))
              )
            )
          )
        )
        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (br $vLoop)
      )
    )
  )
)

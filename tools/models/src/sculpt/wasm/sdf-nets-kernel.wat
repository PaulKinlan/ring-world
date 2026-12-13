;; Zero-import bounded v128 SIMD kernel for declarative 4-voxel-wide SDF evaluation
;; and dual Surface-Nets isosurface extraction in tools/models/src/sculpt/.
;; Bounded growable linear memory: 16 pages (1 MiB) initial, 512 pages (32 MiB) max.
;; Strictly <= 4,096 bytes for synchronous compilation.
(module
  (memory (export "memory") 16 512)

  ;; Fast v128 f32x4 sine/cosine helper (range-reduced via 1/(2*pi) for twist/bend warps).
  (func $sin_f32x4 (param $x v128) (result v128)
    (local $t v128)
    (local $t2 v128)
    ;; reduce x to [-pi, pi]
    (local.set $t
      (f32x4.sub
        (local.get $x)
        (f32x4.mul
          (f32x4.nearest (f32x4.mul (local.get $x) (v128.const f32x4 0.15915494 0.15915494 0.15915494 0.15915494)))
          (v128.const f32x4 6.2831855 6.2831855 6.2831855 6.2831855))))
    (local.set $t2 (f32x4.mul (local.get $t) (local.get $t)))
    ;; t * (1 - t^2 * (1/6 - t^2 * (1/120 - t^2 * 1/5040)))
    (f32x4.mul
      (local.get $t)
      (f32x4.sub
        (v128.const f32x4 1.0 1.0 1.0 1.0)
        (f32x4.mul
          (local.get $t2)
          (f32x4.sub
            (v128.const f32x4 0.16666667 0.16666667 0.16666667 0.16666667)
            (f32x4.mul
              (local.get $t2)
              (f32x4.sub
                (v128.const f32x4 0.008333334 0.008333334 0.008333334 0.008333334)
                (f32x4.mul (local.get $t2) (v128.const f32x4 0.0001984127 0.0001984127 0.0001984127 0.0001984127))))))))
  )

  (func $cos_f32x4 (param $x v128) (result v128)
    (call $sin_f32x4 (f32x4.add (local.get $x) (v128.const f32x4 1.5707964 1.5707964 1.5707964 1.5707964)))
  )

  ;; Helper: loads voxel corner [0..7] distance around base grid index $cBase.
  (func $corner_dist (param $gridPtr i32) (param $cBase i32) (param $corner i32) (param $strideY i32) (param $strideZ i32) (result f32)
    (f32.load
      (i32.add
        (local.get $gridPtr)
        (i32.shl
          (i32.add
            (local.get $cBase)
            (i32.add
              (i32.and (local.get $corner) (i32.const 1))
              (i32.add
                (i32.mul (i32.and (i32.shr_u (local.get $corner) (i32.const 1)) (i32.const 1)) (local.get $strideY))
                (i32.mul (i32.shr_u (local.get $corner) (i32.const 2)) (local.get $strideZ)))))
          (i32.const 2))))
  )

  ;; Helper: writes an outward quad [a,b,c, a,c,d] or flipped [a,d,c, a,c,b] at $outOff.
  (func $emit_quad (param $outPtr i32) (param $tCount i32) (param $a i32) (param $b i32) (param $c i32) (param $d i32) (param $flip i32) (result i32)
    (local $outOff i32)
    (local.set $outOff (i32.add (local.get $outPtr) (i32.mul (local.get $tCount) (i32.const 12))))
    (i32.store (local.get $outOff) (local.get $a))
    (i32.store offset=12 (local.get $outOff) (local.get $a))
    (i32.store offset=8 (local.get $outOff) (local.get $c))
    (i32.store offset=16 (local.get $outOff) (local.get $c))
    (if (local.get $flip)
      (then
        (i32.store offset=4 (local.get $outOff) (local.get $d))
        (i32.store offset=20 (local.get $outOff) (local.get $b))
      )
      (else
        (i32.store offset=4 (local.get $outOff) (local.get $b))
        (i32.store offset=20 (local.get $outOff) (local.get $d))
      )
    )
    (i32.add (local.get $tCount) (i32.const 2))
  )

  ;; Evaluates postfix SDF bytecode across nx * ny * nz grid in 4-wide f32x4 SIMD along X.
  (func (export "eval_sdf_grid_simd")
    (param $nx i32)
    (param $ny i32)
    (param $nz i32)
    (param $ox f32)
    (param $oy f32)
    (param $oz f32)
    (param $dx f32)
    (param $dy f32)
    (param $dz f32)
    (param $opCount i32)
    (param $opsPtr i32)
    (param $paramsPtr i32)
    (param $outGridPtr i32)
    (param $coordStackPtr i32)
    (param $valStackPtr i32)
    (local $iz i32)
    (local $iy i32)
    (local $ix i32)
    (local $opIdx i32)
    (local $opOff i32)
    (local $op i32)
    (local $pOff i32)
    (local $aux0 i32)
    (local $vTop i32)
    (local $cTop i32)
    (local $vx v128)
    (local $vy v128)
    (local $vz v128)
    (local $qx v128)
    (local $qy v128)
    (local $qz v128)
    (local $va v128)
    (local $vb v128)
    (local $vk v128)
    (local $vh v128)
    (local $vZero v128)
    (local $vOne v128)
    (local $vLaneStep v128)
    (local $vDx v128)
    (local $rowBase i32)
    (local $rem i32)
    (local $res v128)

    (local.set $vZero (v128.const f32x4 0.0 0.0 0.0 0.0))
    (local.set $vOne (v128.const f32x4 1.0 1.0 1.0 1.0))
    (local.set $vLaneStep (v128.const f32x4 0.0 1.0 2.0 3.0))
    (local.set $vDx (f32x4.splat (local.get $dx)))

    (local.set $iz (i32.const 0))
    (block $zDone
      (loop $zLoop
        (br_if $zDone (i32.ge_u (local.get $iz) (local.get $nz)))
        (local.set $iy (i32.const 0))
        (block $yDone
          (loop $yLoop
            (br_if $yDone (i32.ge_u (local.get $iy) (local.get $ny)))
            (local.set $rowBase
              (i32.add
                (local.get $outGridPtr)
                (i32.shl (i32.mul (i32.add (i32.mul (local.get $iz) (local.get $ny)) (local.get $iy)) (local.get $nx)) (i32.const 2))))

            (local.set $ix (i32.const 0))
            (block $xDone
              (loop $xLoop
                (br_if $xDone (i32.ge_u (local.get $ix) (local.get $nx)))
                (local.set $vx
                  (f32x4.add
                    (f32x4.splat (local.get $ox))
                    (f32x4.mul (f32x4.add (f32x4.splat (f32.convert_i32_u (local.get $ix))) (local.get $vLaneStep)) (local.get $vDx))))
                (local.set $vy (f32x4.splat (f32.add (local.get $oy) (f32.mul (f32.convert_i32_u (local.get $iy)) (local.get $dy)))))
                (local.set $vz (f32x4.splat (f32.add (local.get $oz) (f32.mul (f32.convert_i32_u (local.get $iz)) (local.get $dz)))))

                (local.set $vTop (i32.const 0))
                (local.set $cTop (i32.const 0))
                (local.set $opIdx (i32.const 0))
                (block $opDone
                  (loop $opLoop
                    (br_if $opDone (i32.ge_u (local.get $opIdx) (local.get $opCount)))
                    (local.set $opOff (i32.add (local.get $opsPtr) (i32.shl (local.get $opIdx) (i32.const 4))))
                    (local.set $op (i32.load (local.get $opOff)))
                    (local.set $pOff (i32.add (local.get $paramsPtr) (i32.load offset=4 (local.get $opOff))))
                    (local.set $aux0 (i32.load offset=8 (local.get $opOff)))

                    ;; 1 = SPHERE [cx, cy, cz, r]
                    (if (i32.eq (local.get $op) (i32.const 1))
                      (then
                        (local.set $qx (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff)))))
                        (local.set $res
                          (f32x4.sub
                            (f32x4.sqrt
                              (f32x4.add
                                (f32x4.mul (local.get $qx) (local.get $qx))
                                (f32x4.add (f32x4.mul (local.get $qy) (local.get $qy)) (f32x4.mul (local.get $qz) (local.get $qz)))))
                            (f32x4.splat (f32.load offset=12 (local.get $pOff)))))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 2 = BOX [cx, cy, cz, roundR, rx, ry, rz, 0]
                    (if (i32.eq (local.get $op) (i32.const 2))
                      (then
                        (local.set $qx (f32x4.sub (f32x4.abs (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff))))) (f32x4.splat (f32.load offset=16 (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (f32x4.abs (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff))))) (f32x4.splat (f32.load offset=20 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (f32x4.abs (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff))))) (f32x4.splat (f32.load offset=24 (local.get $pOff)))))
                        (local.set $va (f32x4.max (local.get $qx) (local.get $vZero)))
                        (local.set $vb (f32x4.max (local.get $qy) (local.get $vZero)))
                        (local.set $vk (f32x4.max (local.get $qz) (local.get $vZero)))
                        (local.set $res
                          (f32x4.sub
                            (f32x4.add
                              (f32x4.sqrt
                                (f32x4.add
                                  (f32x4.mul (local.get $va) (local.get $va))
                                  (f32x4.add (f32x4.mul (local.get $vb) (local.get $vb)) (f32x4.mul (local.get $vk) (local.get $vk)))))
                              (f32x4.min (f32x4.max (local.get $qx) (f32x4.max (local.get $qy) (local.get $qz))) (local.get $vZero)))
                            (f32x4.splat (f32.load offset=12 (local.get $pOff)))))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 3 = CAPSULE (tapered or uniform) [ax, ay, az, r0, bax, bay, baz, invBaDot, dr]
                    (if (i32.eq (local.get $op) (i32.const 3))
                      (then
                        (local.set $qx (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff)))))
                        (local.set $va (f32x4.splat (f32.load offset=16 (local.get $pOff))))
                        (local.set $vb (f32x4.splat (f32.load offset=20 (local.get $pOff))))
                        (local.set $vk (f32x4.splat (f32.load offset=24 (local.get $pOff))))
                        (local.set $vh
                          (f32x4.min (local.get $vOne)
                            (f32x4.max (local.get $vZero)
                              (f32x4.mul
                                (f32x4.add
                                  (f32x4.mul (local.get $qx) (local.get $va))
                                  (f32x4.add (f32x4.mul (local.get $qy) (local.get $vb)) (f32x4.mul (local.get $qz) (local.get $vk))))
                                (f32x4.splat (f32.load offset=28 (local.get $pOff)))))))
                        (local.set $qx (f32x4.sub (local.get $qx) (f32x4.mul (local.get $va) (local.get $vh))))
                        (local.set $qy (f32x4.sub (local.get $qy) (f32x4.mul (local.get $vb) (local.get $vh))))
                        (local.set $qz (f32x4.sub (local.get $qz) (f32x4.mul (local.get $vk) (local.get $vh))))
                        (local.set $res
                          (f32x4.sub
                            (f32x4.sqrt
                              (f32x4.add
                                (f32x4.mul (local.get $qx) (local.get $qx))
                                (f32x4.add (f32x4.mul (local.get $qy) (local.get $qy)) (f32x4.mul (local.get $qz) (local.get $qz)))))
                            (f32x4.add
                              (f32x4.splat (f32.load offset=12 (local.get $pOff)))
                              (f32x4.mul (f32x4.splat (f32.load offset=32 (local.get $pOff))) (local.get $vh)))))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 4 = TORUS [cx, cy, cz, majorR, minorR] (Y-axis ring)
                    (if (i32.eq (local.get $op) (i32.const 4))
                      (then
                        (local.set $qx (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff)))))
                        (local.set $va
                          (f32x4.sub
                            (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $qx) (local.get $qx)) (f32x4.mul (local.get $qz) (local.get $qz))))
                            (f32x4.splat (f32.load offset=12 (local.get $pOff)))))
                        (local.set $res
                          (f32x4.sub
                            (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $va) (local.get $va)) (f32x4.mul (local.get $qy) (local.get $qy))))
                            (f32x4.splat (f32.load offset=16 (local.get $pOff)))))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 5 = ELLIPSOID [cx, cy, cz, invRx, invRy, invRz, invRx2, invRy2, invRz2]
                    (if (i32.eq (local.get $op) (i32.const 5))
                      (then
                        (local.set $qx (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff)))))
                        (local.set $va
                          (f32x4.sqrt
                            (f32x4.add
                              (f32x4.mul (f32x4.mul (local.get $qx) (f32x4.splat (f32.load offset=12 (local.get $pOff)))) (f32x4.mul (local.get $qx) (f32x4.splat (f32.load offset=12 (local.get $pOff)))))
                              (f32x4.add
                                (f32x4.mul (f32x4.mul (local.get $qy) (f32x4.splat (f32.load offset=16 (local.get $pOff)))) (f32x4.mul (local.get $qy) (f32x4.splat (f32.load offset=16 (local.get $pOff)))))
                                (f32x4.mul (f32x4.mul (local.get $qz) (f32x4.splat (f32.load offset=20 (local.get $pOff)))) (f32x4.mul (local.get $qz) (f32x4.splat (f32.load offset=20 (local.get $pOff)))))))))
                        (local.set $vb
                          (f32x4.max
                            (v128.const f32x4 1e-6 1e-6 1e-6 1e-6)
                            (f32x4.sqrt
                              (f32x4.add
                                (f32x4.mul (f32x4.mul (local.get $qx) (f32x4.splat (f32.load offset=24 (local.get $pOff)))) (f32x4.mul (local.get $qx) (f32x4.splat (f32.load offset=24 (local.get $pOff)))))
                                (f32x4.add
                                  (f32x4.mul (f32x4.mul (local.get $qy) (f32x4.splat (f32.load offset=28 (local.get $pOff)))) (f32x4.mul (local.get $qy) (f32x4.splat (f32.load offset=28 (local.get $pOff)))))
                                  (f32x4.mul (f32x4.mul (local.get $qz) (f32x4.splat (f32.load offset=32 (local.get $pOff)))) (f32x4.mul (local.get $qz) (f32x4.splat (f32.load offset=32 (local.get $pOff))))))))))
                        (local.set $res (f32x4.div (f32x4.mul (local.get $va) (f32x4.sub (local.get $va) (local.get $vOne))) (local.get $vb)))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 6 = CYLINDER [cx, cy, cz, radius, halfH, roundR]
                    (if (i32.eq (local.get $op) (i32.const 6))
                      (then
                        (local.set $qx (f32x4.sub (local.get $vx) (f32x4.splat (f32.load (local.get $pOff)))))
                        (local.set $qy (f32x4.sub (f32x4.abs (f32x4.sub (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff))))) (f32x4.splat (f32.load offset=16 (local.get $pOff)))))
                        (local.set $qz (f32x4.sub (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff)))))
                        (local.set $va
                          (f32x4.sub
                            (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $qx) (local.get $qx)) (f32x4.mul (local.get $qz) (local.get $qz))))
                            (f32x4.splat (f32.load offset=12 (local.get $pOff)))))
                        (local.set $vb (f32x4.max (local.get $va) (local.get $vZero)))
                        (local.set $vk (f32x4.max (local.get $qy) (local.get $vZero)))
                        (local.set $res
                          (f32x4.sub
                            (f32x4.add
                              (f32x4.sqrt (f32x4.add (f32x4.mul (local.get $vb) (local.get $vb)) (f32x4.mul (local.get $vk) (local.get $vk))))
                              (f32x4.min (f32x4.max (local.get $va) (local.get $qy)) (local.get $vZero)))
                            (f32x4.splat (f32.load offset=20 (local.get $pOff)))))
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4))) (local.get $res))
                        (local.set $vTop (i32.add (local.get $vTop) (i32.const 1)))
                      )
                    )

                    ;; 10..15 = Binary CSG & Smooth Boolean ops
                    (if (i32.and (i32.ge_u (local.get $op) (i32.const 10)) (i32.le_u (local.get $op) (i32.const 15)))
                      (then
                        (local.set $vTop (i32.sub (local.get $vTop) (i32.const 1)))
                        (local.set $vb (v128.load (i32.add (local.get $valStackPtr) (i32.shl (local.get $vTop) (i32.const 4)))))
                        (local.set $va (v128.load (i32.add (local.get $valStackPtr) (i32.shl (i32.sub (local.get $vTop) (i32.const 1)) (i32.const 4)))))
                        (if (i32.eq (local.get $op) (i32.const 10))
                          (then (local.set $res (f32x4.min (local.get $va) (local.get $vb))))
                        )
                        (if (i32.eq (local.get $op) (i32.const 11))
                          (then (local.set $res (f32x4.max (local.get $va) (f32x4.neg (local.get $vb)))))
                        )
                        (if (i32.eq (local.get $op) (i32.const 12))
                          (then (local.set $res (f32x4.max (local.get $va) (local.get $vb))))
                        )
                        (if (i32.ge_u (local.get $op) (i32.const 13))
                          (then
                            (local.set $vk (f32x4.splat (f32.load (local.get $pOff))))
                            (if (i32.eq (local.get $op) (i32.const 15))
                              (then (local.set $vb (f32x4.neg (local.get $vb))))
                            )
                            (local.set $vh
                              (f32x4.div
                                (f32x4.max (f32x4.sub (local.get $vk) (f32x4.abs (f32x4.sub (local.get $va) (local.get $vb)))) (local.get $vZero))
                                (local.get $vk)))
                            (if (i32.eq (local.get $op) (i32.const 13))
                              (then
                                (local.set $res
                                  (f32x4.sub
                                    (f32x4.min (local.get $va) (local.get $vb))
                                    (f32x4.mul (f32x4.mul (local.get $vh) (local.get $vh)) (f32x4.mul (local.get $vk) (v128.const f32x4 0.25 0.25 0.25 0.25)))))
                              )
                              (else
                                (local.set $res
                                  (f32x4.add
                                    (f32x4.max (local.get $va) (local.get $vb))
                                    (f32x4.mul (f32x4.mul (local.get $vh) (local.get $vh)) (f32x4.mul (local.get $vk) (v128.const f32x4 0.25 0.25 0.25 0.25)))))
                              )
                            )
                          )
                        )
                        (v128.store (i32.add (local.get $valStackPtr) (i32.shl (i32.sub (local.get $vTop) (i32.const 1)) (i32.const 4))) (local.get $res))
                      )
                    )

                    ;; 20 = PUSH_AFFINE [12 floats = inverse 3x4 row-major matrix]
                    (if (i32.eq (local.get $op) (i32.const 20))
                      (then
                        (local.set $rem (i32.add (local.get $coordStackPtr) (i32.mul (local.get $cTop) (i32.const 48))))
                        (v128.store (local.get $rem) (local.get $vx))
                        (v128.store offset=16 (local.get $rem) (local.get $vy))
                        (v128.store offset=32 (local.get $rem) (local.get $vz))
                        (local.set $cTop (i32.add (local.get $cTop) (i32.const 1)))
                        (local.set $qx
                          (f32x4.add
                            (f32x4.add
                              (f32x4.mul (local.get $vx) (f32x4.splat (f32.load (local.get $pOff))))
                              (f32x4.mul (local.get $vy) (f32x4.splat (f32.load offset=4 (local.get $pOff)))))
                            (f32x4.add
                              (f32x4.mul (local.get $vz) (f32x4.splat (f32.load offset=8 (local.get $pOff))))
                              (f32x4.splat (f32.load offset=12 (local.get $pOff))))))
                        (local.set $qy
                          (f32x4.add
                            (f32x4.add
                              (f32x4.mul (local.get $vx) (f32x4.splat (f32.load offset=16 (local.get $pOff))))
                              (f32x4.mul (local.get $vy) (f32x4.splat (f32.load offset=20 (local.get $pOff)))))
                            (f32x4.add
                              (f32x4.mul (local.get $vz) (f32x4.splat (f32.load offset=24 (local.get $pOff))))
                              (f32x4.splat (f32.load offset=28 (local.get $pOff))))))
                        (local.set $qz
                          (f32x4.add
                            (f32x4.add
                              (f32x4.mul (local.get $vx) (f32x4.splat (f32.load offset=32 (local.get $pOff))))
                              (f32x4.mul (local.get $vy) (f32x4.splat (f32.load offset=36 (local.get $pOff)))))
                            (f32x4.add
                              (f32x4.mul (local.get $vz) (f32x4.splat (f32.load offset=40 (local.get $pOff))))
                              (f32x4.splat (f32.load offset=44 (local.get $pOff))))))
                        (local.set $vx (local.get $qx))
                        (local.set $vy (local.get $qy))
                        (local.set $vz (local.get $qz))
                      )
                    )

                    ;; 21 = POP_COORD
                    (if (i32.eq (local.get $op) (i32.const 21))
                      (then
                        (local.set $cTop (i32.sub (local.get $cTop) (i32.const 1)))
                        (local.set $rem (i32.add (local.get $coordStackPtr) (i32.mul (local.get $cTop) (i32.const 48))))
                        (local.set $vx (v128.load (local.get $rem)))
                        (local.set $vy (v128.load offset=16 (local.get $rem)))
                        (local.set $vz (v128.load offset=32 (local.get $rem)))
                      )
                    )

                    ;; 22 = SCALE_DIST [scale]
                    (if (i32.eq (local.get $op) (i32.const 22))
                      (then
                        (local.set $rem (i32.add (local.get $valStackPtr) (i32.shl (i32.sub (local.get $vTop) (i32.const 1)) (i32.const 4))))
                        (v128.store (local.get $rem)
                          (f32x4.mul (v128.load (local.get $rem)) (f32x4.splat (f32.load (local.get $pOff)))))
                      )
                    )

                    ;; 23 = PUSH_WARP (aux0=0: twist Y [k]; aux0=1: bend X [k])
                    (if (i32.eq (local.get $op) (i32.const 23))
                      (then
                        (local.set $rem (i32.add (local.get $coordStackPtr) (i32.mul (local.get $cTop) (i32.const 48))))
                        (v128.store (local.get $rem) (local.get $vx))
                        (v128.store offset=16 (local.get $rem) (local.get $vy))
                        (v128.store offset=32 (local.get $rem) (local.get $vz))
                        (local.set $cTop (i32.add (local.get $cTop) (i32.const 1)))
                        (local.set $vk (f32x4.splat (f32.load (local.get $pOff))))
                        (if (i32.eqz (local.get $aux0))
                          (then
                            (local.set $vh (f32x4.mul (local.get $vy) (local.get $vk)))
                            (local.set $va (call $cos_f32x4 (local.get $vh)))
                            (local.set $vb (call $sin_f32x4 (local.get $vh)))
                            (local.set $qx (f32x4.sub (f32x4.mul (local.get $va) (local.get $vx)) (f32x4.mul (local.get $vb) (local.get $vz))))
                            (local.set $qz (f32x4.add (f32x4.mul (local.get $vb) (local.get $vx)) (f32x4.mul (local.get $va) (local.get $vz))))
                            (local.set $vx (local.get $qx))
                            (local.set $vz (local.get $qz))
                          )
                          (else
                            (local.set $vh (f32x4.mul (local.get $vx) (local.get $vk)))
                            (local.set $va (call $cos_f32x4 (local.get $vh)))
                            (local.set $vb (call $sin_f32x4 (local.get $vh)))
                            (local.set $qx (f32x4.sub (f32x4.mul (local.get $va) (local.get $vx)) (f32x4.mul (local.get $vb) (local.get $vy))))
                            (local.set $qy (f32x4.add (f32x4.mul (local.get $vb) (local.get $vx)) (f32x4.mul (local.get $va) (local.get $vy))))
                            (local.set $vx (local.get $qx))
                            (local.set $vy (local.get $qy))
                          )
                        )
                      )
                    )

                    (local.set $opIdx (i32.add (local.get $opIdx) (i32.const 1)))
                    (br $opLoop)
                  )
                )

                (local.set $res (v128.load (local.get $valStackPtr)))
                (local.set $rem (i32.sub (local.get $nx) (local.get $ix)))
                (if (i32.ge_u (local.get $rem) (i32.const 4))
                  (then
                    (v128.store align=4 (i32.add (local.get $rowBase) (i32.shl (local.get $ix) (i32.const 2))) (local.get $res))
                  )
                  (else
                    (local.set $opOff (i32.add (local.get $rowBase) (i32.shl (local.get $ix) (i32.const 2))))
                    (f32.store (local.get $opOff) (f32x4.extract_lane 0 (local.get $res)))
                    (if (i32.ge_u (local.get $rem) (i32.const 2))
                      (then (f32.store offset=4 (local.get $opOff) (f32x4.extract_lane 1 (local.get $res))))
                    )
                    (if (i32.ge_u (local.get $rem) (i32.const 3))
                      (then (f32.store offset=8 (local.get $opOff) (f32x4.extract_lane 2 (local.get $res))))
                    )
                  )
                )

                (local.set $ix (i32.add (local.get $ix) (i32.const 4)))
                (br $xLoop)
              )
            )
            (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
            (br $yLoop)
          )
        )
        (local.set $iz (i32.add (local.get $iz) (i32.const 1)))
        (br $zLoop)
      )
    )
  )

  ;; Dual Surface-Nets mesher over scalar SDF grid [nx, ny, nz].
  ;; Emits 16 B aligned [x, y, z, 0] positions at $outPosPtr and CCW outward triangles at $outIdxPtr.
  ;; Writes [vertCount, triCount] into $countsOutPtr.
  (func (export "surface_nets_extract")
    (param $nx i32)
    (param $ny i32)
    (param $nz i32)
    (param $ox f32)
    (param $oy f32)
    (param $oz f32)
    (param $dx f32)
    (param $dy f32)
    (param $dz f32)
    (param $gridPtr i32)
    (param $cellVertPtr i32)
    (param $edgeLUTPtr i32) ;; 24 u8 pairs = 48 bytes: [c0, c1] for 12 cube edges, plus 24 u8 corner coords = 24 bytes -> 72 bytes
    (param $outPosPtr i32)
    (param $outIdxPtr i32)
    (param $countsOutPtr i32)
    (local $iz i32)
    (local $iy i32)
    (local $ix i32)
    (local $cx i32)
    (local $cy i32)
    (local $cz i32)
    (local $strideY i32)
    (local $strideZ i32)
    (local $cBase i32)
    (local $mask i32)
    (local $e i32)
    (local $c0 i32)
    (local $c1 i32)
    (local $d0 f32)
    (local $d1 f32)
    (local $t f32)
    (local $sx f32)
    (local $sy f32)
    (local $sz f32)
    (local $crossings i32)
    (local $vCount i32)
    (local $tCount i32)
    (local $cellIdx i32)
    (local $outOff i32)
    (local $a i32)
    (local $b i32)
    (local $c i32)
    (local $d i32)
    (local $flip i32)

    (local.set $cx (i32.sub (local.get $nx) (i32.const 1)))
    (local.set $cy (i32.sub (local.get $ny) (i32.const 1)))
    (local.set $cz (i32.sub (local.get $nz) (i32.const 1)))
    (local.set $strideY (local.get $nx))
    (local.set $strideZ (i32.mul (local.get $nx) (local.get $ny)))
    (local.set $vCount (i32.const 0))
    (local.set $tCount (i32.const 0))

    ;; Pass 1: dual vertex placement per active cell
    (local.set $iz (i32.const 0))
    (block $z1Done
      (loop $z1Loop
        (br_if $z1Done (i32.ge_u (local.get $iz) (local.get $cz)))
        (local.set $iy (i32.const 0))
        (block $y1Done
          (loop $y1Loop
            (br_if $y1Done (i32.ge_u (local.get $iy) (local.get $cy)))
            (local.set $ix (i32.const 0))
            (block $x1Done
              (loop $x1Loop
                (br_if $x1Done (i32.ge_u (local.get $ix) (local.get $cx)))
                (local.set $cellIdx (i32.add (i32.mul (i32.add (i32.mul (local.get $iz) (local.get $cy)) (local.get $iy)) (local.get $cx)) (local.get $ix)))
                (local.set $cBase (i32.add (i32.mul (local.get $iz) (local.get $strideZ)) (i32.add (i32.mul (local.get $iy) (local.get $strideY)) (local.get $ix))))

                ;; Check 8 corners bitmask (d < 0)
                (local.set $mask (i32.const 0))
                (local.set $e (i32.const 0))
                (block $mDone
                  (loop $mLoop
                    (br_if $mDone (i32.ge_u (local.get $e) (i32.const 8)))
                    (if (f32.lt (call $corner_dist (local.get $gridPtr) (local.get $cBase) (local.get $e) (local.get $strideY) (local.get $strideZ)) (f32.const 0.0))
                      (then (local.set $mask (i32.or (local.get $mask) (i32.shl (i32.const 1) (local.get $e)))))
                    )
                    (local.set $e (i32.add (local.get $e) (i32.const 1)))
                    (br $mLoop)
                  )
                )

                (if (i32.or (i32.eqz (local.get $mask)) (i32.eq (local.get $mask) (i32.const 255)))
                  (then
                    (i32.store (i32.add (local.get $cellVertPtr) (i32.shl (local.get $cellIdx) (i32.const 2))) (i32.const -1))
                  )
                  (else
                    (local.set $sx (f32.const 0.0))
                    (local.set $sy (f32.const 0.0))
                    (local.set $sz (f32.const 0.0))
                    (local.set $crossings (i32.const 0))
                    (local.set $e (i32.const 0))
                    (block $e1Done
                      (loop $e1Loop
                        (br_if $e1Done (i32.ge_u (local.get $e) (i32.const 12)))
                        (local.set $c0 (i32.load8_u (i32.add (local.get $edgeLUTPtr) (i32.shl (local.get $e) (i32.const 1)))))
                        (local.set $c1 (i32.load8_u (i32.add (local.get $edgeLUTPtr) (i32.add (i32.shl (local.get $e) (i32.const 1)) (i32.const 1)))))
                        (if (i32.ne
                              (i32.and (i32.shr_u (local.get $mask) (local.get $c0)) (i32.const 1))
                              (i32.and (i32.shr_u (local.get $mask) (local.get $c1)) (i32.const 1)))
                          (then
                            (local.set $d0 (call $corner_dist (local.get $gridPtr) (local.get $cBase) (local.get $c0) (local.get $strideY) (local.get $strideZ)))
                            (local.set $d1 (call $corner_dist (local.get $gridPtr) (local.get $cBase) (local.get $c1) (local.get $strideY) (local.get $strideZ)))
                            (local.set $t (f32.div (local.get $d0) (f32.sub (local.get $d0) (local.get $d1))))
                            (local.set $sx
                              (f32.add (local.get $sx)
                                (f32.add
                                  (f32.convert_i32_u (i32.and (local.get $c0) (i32.const 1)))
                                  (f32.mul (local.get $t) (f32.convert_i32_s (i32.sub (i32.and (local.get $c1) (i32.const 1)) (i32.and (local.get $c0) (i32.const 1))))))))
                            (local.set $sy
                              (f32.add (local.get $sy)
                                (f32.add
                                  (f32.convert_i32_u (i32.and (i32.shr_u (local.get $c0) (i32.const 1)) (i32.const 1)))
                                  (f32.mul (local.get $t) (f32.convert_i32_s (i32.sub (i32.and (i32.shr_u (local.get $c1) (i32.const 1)) (i32.const 1)) (i32.and (i32.shr_u (local.get $c0) (i32.const 1)) (i32.const 1))))))))
                            (local.set $sz
                              (f32.add (local.get $sz)
                                (f32.add
                                  (f32.convert_i32_u (i32.shr_u (local.get $c0) (i32.const 2)))
                                  (f32.mul (local.get $t) (f32.convert_i32_s (i32.sub (i32.shr_u (local.get $c1) (i32.const 2)) (i32.shr_u (local.get $c0) (i32.const 2))))))))
                            (local.set $crossings (i32.add (local.get $crossings) (i32.const 1)))
                          )
                        )
                        (local.set $e (i32.add (local.get $e) (i32.const 1)))
                        (br $e1Loop)
                      )
                    )
                    (local.set $d0 (f32.div (f32.const 1.0) (f32.convert_i32_u (local.get $crossings))))
                    (local.set $outOff (i32.add (local.get $outPosPtr) (i32.shl (local.get $vCount) (i32.const 4))))
                    (f32.store (local.get $outOff) (f32.add (local.get $ox) (f32.mul (f32.add (f32.convert_i32_u (local.get $ix)) (f32.mul (local.get $sx) (local.get $d0))) (local.get $dx))))
                    (f32.store offset=4 (local.get $outOff) (f32.add (local.get $oy) (f32.mul (f32.add (f32.convert_i32_u (local.get $iy)) (f32.mul (local.get $sy) (local.get $d0))) (local.get $dy))))
                    (f32.store offset=8 (local.get $outOff) (f32.add (local.get $oz) (f32.mul (f32.add (f32.convert_i32_u (local.get $iz)) (f32.mul (local.get $sz) (local.get $d0))) (local.get $dz))))
                    (f32.store offset=12 (local.get $outOff) (f32.const 0.0))
                    (i32.store (i32.add (local.get $cellVertPtr) (i32.shl (local.get $cellIdx) (i32.const 2))) (local.get $vCount))
                    (local.set $vCount (i32.add (local.get $vCount) (i32.const 1)))
                  )
                )

                (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
                (br $x1Loop)
              )
            )
            (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
            (br $y1Loop)
          )
        )
        (local.set $iz (i32.add (local.get $iz) (i32.const 1)))
        (br $z1Loop)
      )
    )

    ;; Pass 2: emit outward CCW quads along interior +X, +Y, +Z grid edges
    (local.set $iz (i32.const 0))
    (block $z2Done
      (loop $z2Loop
        (br_if $z2Done (i32.ge_u (local.get $iz) (local.get $cz)))
        (local.set $iy (i32.const 0))
        (block $y2Done
          (loop $y2Loop
            (br_if $y2Done (i32.ge_u (local.get $iy) (local.get $cy)))
            (local.set $ix (i32.const 0))
            (block $x2Done
              (loop $x2Loop
                (br_if $x2Done (i32.ge_u (local.get $ix) (local.get $cx)))
                (local.set $cBase (i32.add (i32.mul (local.get $iz) (local.get $strideZ)) (i32.add (i32.mul (local.get $iy) (local.get $strideY)) (local.get $ix))))
                (local.set $d0 (f32.load (i32.add (local.get $gridPtr) (i32.shl (local.get $cBase) (i32.const 2)))))
                (local.set $c0 (f32.lt (local.get $d0) (f32.const 0.0)))
                (local.set $cellIdx (i32.add (i32.mul (i32.add (i32.mul (local.get $iz) (local.get $cy)) (local.get $iy)) (local.get $cx)) (local.get $ix)))

                ;; Edge +X (requires iy > 0 && iz > 0)
                (if (i32.and (i32.gt_u (local.get $iy) (i32.const 0)) (i32.gt_u (local.get $iz) (i32.const 0)))
                  (then
                    (local.set $d1 (f32.load (i32.add (local.get $gridPtr) (i32.shl (i32.add (local.get $cBase) (i32.const 1)) (i32.const 2)))))
                    (local.set $c1 (f32.lt (local.get $d1) (f32.const 0.0)))
                    (if (i32.ne (local.get $c0) (local.get $c1))
                      (then
                        (local.set $tCount
                          (call $emit_quad
                            (local.get $outIdxPtr)
                            (local.get $tCount)
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (local.get $cellIdx) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (local.get $cx)) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (i32.sub (local.get $cellIdx) (local.get $cx)) (i32.mul (local.get $cx) (local.get $cy))) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (i32.mul (local.get $cx) (local.get $cy))) (i32.const 2))))
                            (i32.eqz (local.get $c0))))
                      )
                    )
                  )
                )

                ;; Edge +Y (requires ix > 0 && iz > 0)
                (if (i32.and (i32.gt_u (local.get $ix) (i32.const 0)) (i32.gt_u (local.get $iz) (i32.const 0)))
                  (then
                    (local.set $d1 (f32.load (i32.add (local.get $gridPtr) (i32.shl (i32.add (local.get $cBase) (local.get $strideY)) (i32.const 2)))))
                    (local.set $c1 (f32.lt (local.get $d1) (f32.const 0.0)))
                    (if (i32.ne (local.get $c0) (local.get $c1))
                      (then
                        (local.set $tCount
                          (call $emit_quad
                            (local.get $outIdxPtr)
                            (local.get $tCount)
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (local.get $cellIdx) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (i32.mul (local.get $cx) (local.get $cy))) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (i32.sub (local.get $cellIdx) (i32.const 1)) (i32.mul (local.get $cx) (local.get $cy))) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (i32.const 1)) (i32.const 2))))
                            (i32.eqz (local.get $c0))))
                      )
                    )
                  )
                )

                ;; Edge +Z (requires ix > 0 && iy > 0)
                (if (i32.and (i32.gt_u (local.get $ix) (i32.const 0)) (i32.gt_u (local.get $iy) (i32.const 0)))
                  (then
                    (local.set $d1 (f32.load (i32.add (local.get $gridPtr) (i32.shl (i32.add (local.get $cBase) (local.get $strideZ)) (i32.const 2)))))
                    (local.set $c1 (f32.lt (local.get $d1) (f32.const 0.0)))
                    (if (i32.ne (local.get $c0) (local.get $c1))
                      (then
                        (local.set $tCount
                          (call $emit_quad
                            (local.get $outIdxPtr)
                            (local.get $tCount)
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (local.get $cellIdx) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (i32.const 1)) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (i32.sub (local.get $cellIdx) (i32.const 1)) (local.get $cx)) (i32.const 2))))
                            (i32.load (i32.add (local.get $cellVertPtr) (i32.shl (i32.sub (local.get $cellIdx) (local.get $cx)) (i32.const 2))))
                            (i32.eqz (local.get $c0))))
                      )
                    )
                  )
                )

                (local.set $ix (i32.add (local.get $ix) (i32.const 1)))
                (br $x2Loop)
              )
            )
            (local.set $iy (i32.add (local.get $iy) (i32.const 1)))
            (br $y2Loop)
          )
        )
        (local.set $iz (i32.add (local.get $iz) (i32.const 1)))
        (br $z2Loop)
      )
    )

    (i32.store (local.get $countsOutPtr) (local.get $vCount))
    (i32.store offset=4 (local.get $countsOutPtr) (local.get $tCount))
  )
)

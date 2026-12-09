;; Synchronous zero-import zero-call WAT/WASM kernel for `packPlantTile` (residency.ts)
;; and `interleaveTreeVertices` (meshes.ts), strictly <= 4,096 B.
(module
  (memory (export "memory") 4)

  ;; Resumable tile packer (`packPlantTile`) with fully inlined math & zero per-row calls.
  ;; Returns `0` when complete, or `1` when requesting `variantSlotOf(reqSpecies, reqVariant)`.
  (func (export "pack_plant_tile_step") (param $cfg i32) (result i32)
    (local $rawCount i32)
    (local $maxByOut i32)
    (local $srcPtr i32)
    (local $outPtr i32)
    (local $lutPtr i32)
    (local $lutSpCap i32)
    (local $i i32)
    (local $written i32)
    (local $maskLo i32)
    (local $maskHi i32)
    (local $minH f64)
    (local $maxH f64)
    (local $hasResolved i32)
    (local $vSlot i32)

    (local $so i32)
    (local $spF f64)
    (local $varF f64)
    (local $fl f64)
    (local $spR f64)
    (local $varR f64)
    (local $species i32)
    (local $variant i32)

    (local $ds f64)
    (local $du f64)
    (local $h32 f32)
    (local $h f64)
    (local $rawYaw f64)
    (local $scale f64)
    (local $rawTint f64)
    (local $yaw f64)
    (local $wrapped f64)
    (local $tint f64)
    (local $norm f64)
    (local $scaled f64)
    (local $qDs i32)
    (local $qDu i32)
    (local $qYaw i32)
    (local $qScale i32)
    (local $qTint i32)
    (local $rank12 i32)
    (local $dst i32)
    (local $invRaw4096 f64)

    (local.set $rawCount (i32.load offset=0 (local.get $cfg)))
    (local.set $maxByOut (i32.load offset=4 (local.get $cfg)))
    (local.set $srcPtr (i32.load offset=8 (local.get $cfg)))
    (local.set $outPtr (i32.load offset=12 (local.get $cfg)))
    (local.set $lutPtr (i32.load offset=16 (local.get $cfg)))
    (local.set $lutSpCap (i32.load offset=20 (local.get $cfg)))

    (local.set $i (i32.load offset=24 (local.get $cfg)))
    (local.set $written (i32.load offset=28 (local.get $cfg)))
    (local.set $maskLo (i32.load offset=32 (local.get $cfg)))
    (local.set $maskHi (i32.load offset=36 (local.get $cfg)))
    (local.set $minH (f64.load offset=40 (local.get $cfg)))
    (local.set $maxH (f64.load offset=48 (local.get $cfg)))
    (local.set $hasResolved (i32.load offset=64 (local.get $cfg)))
    (local.set $invRaw4096
      (if (result f64) (i32.gt_s (local.get $rawCount) (i32.const 0))
        (then (f64.div (f64.const 4096.0) (f64.convert_i32_s (local.get $rawCount))))
        (else (f64.const 0.0))
      )
    )

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $rawCount)))
        (br_if $done (i32.ge_s (local.get $written) (local.get $maxByOut)))

        (local.set $so (i32.add (local.get $srcPtr) (i32.shl (local.get $i) (i32.const 5))))

        (block $next
          (if (local.get $hasResolved)
            (then
              (local.set $vSlot (i32.load offset=68 (local.get $cfg)))
              (i32.store offset=64 (local.get $cfg) (i32.const 0))
              (local.set $hasResolved (i32.const 0))
            )
            (else
              (local.set $spF (f64.promote_f32 (f32.load offset=20 (local.get $so))))
              (local.set $varF (f64.promote_f32 (f32.load offset=24 (local.get $so))))
              (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $spF)) (f64.const inf))))
              (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $varF)) (f64.const inf))))

              ;; Inline Math.round(spF)
              (local.set $fl (f64.floor (local.get $spF)))
              (local.set $spR
                (select
                  (f64.add (local.get $fl) (f64.const 1.0))
                  (local.get $fl)
                  (f64.ge (f64.sub (local.get $spF) (local.get $fl)) (f64.const 0.5))
                )
              )
              ;; Inline Math.round(varF)
              (local.set $fl (f64.floor (local.get $varF)))
              (local.set $varR
                (select
                  (f64.add (local.get $fl) (f64.const 1.0))
                  (local.get $fl)
                  (f64.ge (f64.sub (local.get $varF) (local.get $fl)) (f64.const 0.5))
                )
              )

              (br_if $next (f64.lt (local.get $spR) (f64.const 0.0)))
              (br_if $next (f64.gt (local.get $spR) (f64.const 2147483647.0)))
              (br_if $next (f64.lt (local.get $varR) (f64.const 0.0)))
              (br_if $next (f64.ge (local.get $varR) (f64.const 4.0)))

              (local.set $species (i32.trunc_f64_s (local.get $spR)))
              (local.set $variant (i32.trunc_f64_s (local.get $varR)))

              (if (i32.lt_s (local.get $species) (local.get $lutSpCap))
                (then
                  (local.set $vSlot
                    (i32.load
                      (i32.add
                        (local.get $lutPtr)
                        (i32.shl (i32.add (i32.shl (local.get $species) (i32.const 2)) (local.get $variant)) (i32.const 2))
                      )
                    )
                  )
                  (if (i32.eq (local.get $vSlot) (i32.const -2))
                    (then
                      (i32.store offset=24 (local.get $cfg) (local.get $i))
                      (i32.store offset=28 (local.get $cfg) (local.get $written))
                      (i32.store offset=32 (local.get $cfg) (local.get $maskLo))
                      (i32.store offset=36 (local.get $cfg) (local.get $maskHi))
                      (f64.store offset=40 (local.get $cfg) (local.get $minH))
                      (f64.store offset=48 (local.get $cfg) (local.get $maxH))
                      (i32.store offset=56 (local.get $cfg) (local.get $species))
                      (i32.store offset=60 (local.get $cfg) (local.get $variant))
                      (return (i32.const 1))
                    )
                  )
                )
                (else
                  (i32.store offset=24 (local.get $cfg) (local.get $i))
                  (i32.store offset=28 (local.get $cfg) (local.get $written))
                  (i32.store offset=32 (local.get $cfg) (local.get $maskLo))
                  (i32.store offset=36 (local.get $cfg) (local.get $maskHi))
                  (f64.store offset=40 (local.get $cfg) (local.get $minH))
                  (f64.store offset=48 (local.get $cfg) (local.get $maxH))
                  (i32.store offset=56 (local.get $cfg) (local.get $species))
                  (i32.store offset=60 (local.get $cfg) (local.get $variant))
                  (return (i32.const 1))
                )
              )
            )
          )

          (br_if $next (i32.lt_s (local.get $vSlot) (i32.const 0)))
          (br_if $next (i32.ge_s (local.get $vSlot) (i32.const 64)))

          (local.set $ds (f64.promote_f32 (f32.load offset=0 (local.get $so))))
          (local.set $du (f64.promote_f32 (f32.load offset=4 (local.get $so))))
          (local.set $h32 (f32.load offset=8 (local.get $so)))
          (local.set $h (f64.promote_f32 (local.get $h32)))
          (local.set $rawYaw (f64.promote_f32 (f32.load offset=12 (local.get $so))))
          (local.set $scale (f64.promote_f32 (f32.load offset=16 (local.get $so))))

          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $ds)) (f64.const inf))))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $du)) (f64.const inf))))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $h)) (f64.const inf))))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $rawYaw)) (f64.const inf))))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $scale)) (f64.const inf))))
          (br_if $next (f64.le (local.get $scale) (f64.const 0.0)))

          ;; Fast path when rawYaw already in (0, TWO_PI); else exact floorMod parity
          (if (i32.and (f64.gt (local.get $rawYaw) (f64.const 0.0)) (f64.lt (local.get $rawYaw) (f64.const 6.283185307179586)))
            (then (local.set $yaw (local.get $rawYaw)))
            (else
              (local.set $yaw
                (f64.sub
                  (local.get $rawYaw)
                  (f64.mul
                    (f64.trunc (f64.div (local.get $rawYaw) (f64.const 6.283185307179586)))
                    (f64.const 6.283185307179586)
                  )
                )
              )
              (if (f64.eq (local.get $yaw) (f64.const 0.0))
                (then (local.set $yaw (f64.const 0.0)))
                (else
                  (if (f64.lt (local.get $yaw) (f64.const 0.0))
                    (then
                      (local.set $wrapped (f64.add (local.get $yaw) (f64.const 6.283185307179586)))
                      (local.set $yaw
                        (select
                          (f64.const 0.0)
                          (local.get $wrapped)
                          (f64.ge (local.get $wrapped) (f64.const 6.283185307179586))
                        )
                      )
                    )
                  )
                )
              )
            )
          )

          ;; qDs = clampU16(ds * invEdge)
          (local.set $norm (f64.mul (local.get $ds) (f64.const 0.00390625)))
          (if (f64.le (local.get $norm) (f64.const 0.0))
            (then (local.set $qDs (i32.const 0)))
            (else
              (if (f64.ge (local.get $norm) (f64.const 1.0))
                (then (local.set $qDs (i32.const 65535)))
                (else
                  (local.set $scaled (f64.mul (local.get $norm) (f64.const 65535.0)))
                  (local.set $fl (f64.floor (local.get $scaled)))
                  (local.set $qDs
                    (i32.trunc_f64_s
                      (select
                        (f64.add (local.get $fl) (f64.const 1.0))
                        (local.get $fl)
                        (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
                      )
                    )
                  )
                )
              )
            )
          )

          ;; qDu = clampU16(du * invEdge)
          (local.set $norm (f64.mul (local.get $du) (f64.const 0.00390625)))
          (if (f64.le (local.get $norm) (f64.const 0.0))
            (then (local.set $qDu (i32.const 0)))
            (else
              (if (f64.ge (local.get $norm) (f64.const 1.0))
                (then (local.set $qDu (i32.const 65535)))
                (else
                  (local.set $scaled (f64.mul (local.get $norm) (f64.const 65535.0)))
                  (local.set $fl (f64.floor (local.get $scaled)))
                  (local.set $qDu
                    (i32.trunc_f64_s
                      (select
                        (f64.add (local.get $fl) (f64.const 1.0))
                        (local.get $fl)
                        (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
                      )
                    )
                  )
                )
              )
            )
          )

          ;; qYaw = clampU16(yaw * INV_TWO_PI)
          (local.set $norm (f64.mul (local.get $yaw) (f64.const 0.15915494309189535)))
          (if (f64.le (local.get $norm) (f64.const 0.0))
            (then (local.set $qYaw (i32.const 0)))
            (else
              (if (f64.ge (local.get $norm) (f64.const 1.0))
                (then (local.set $qYaw (i32.const 65535)))
                (else
                  (local.set $scaled (f64.mul (local.get $norm) (f64.const 65535.0)))
                  (local.set $fl (f64.floor (local.get $scaled)))
                  (local.set $qYaw
                    (i32.trunc_f64_s
                      (select
                        (f64.add (local.get $fl) (f64.const 1.0))
                        (local.get $fl)
                        (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
                      )
                    )
                  )
                )
              )
            )
          )

          ;; qScale = clampU16(scale * invScale)
          (local.set $norm (f64.mul (local.get $scale) (f64.const 0.0625)))
          (if (f64.le (local.get $norm) (f64.const 0.0))
            (then (local.set $qScale (i32.const 0)))
            (else
              (if (f64.ge (local.get $norm) (f64.const 1.0))
                (then (local.set $qScale (i32.const 65535)))
                (else
                  (local.set $scaled (f64.mul (local.get $norm) (f64.const 65535.0)))
                  (local.set $fl (f64.floor (local.get $scaled)))
                  (local.set $qScale
                    (i32.trunc_f64_s
                      (select
                        (f64.add (local.get $fl) (f64.const 1.0))
                        (local.get $fl)
                        (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
                      )
                    )
                  )
                )
              )
            )
          )

          ;; tint & qTint
          (local.set $rawTint (f64.promote_f32 (f32.load offset=28 (local.get $so))))
          (local.set $tint
            (select
              (local.get $rawTint)
              (f64.const 0.0)
              (f64.lt (f64.abs (local.get $rawTint)) (f64.const inf))
            )
          )
          (if (f64.le (local.get $tint) (f64.const 0.0))
            (then (local.set $qTint (i32.const 0)))
            (else
              (if (f64.ge (local.get $tint) (f64.const 1.0))
                (then (local.set $qTint (i32.const 1023)))
                (else
                  (local.set $scaled (f64.mul (local.get $tint) (f64.const 1023.0)))
                  (local.set $fl (f64.floor (local.get $scaled)))
                  (local.set $qTint
                    (i32.trunc_f64_s
                      (select
                        (f64.add (local.get $fl) (f64.const 1.0))
                        (local.get $fl)
                        (f64.ge (f64.sub (local.get $scaled) (local.get $fl)) (f64.const 0.5))
                      )
                    )
                  )
                )
              )
            )
          )

          ;; rank12 = min(4095, floor(i * 4096 / rawCount))
          (local.set $rank12
            (i32.trunc_f64_s (f64.floor (f64.mul (f64.convert_i32_s (local.get $i)) (local.get $invRaw4096))))
          )
          (if (i32.gt_s (local.get $rank12) (i32.const 4095))
            (then (local.set $rank12 (i32.const 4095)))
          )

          (local.set $dst (i32.add (local.get $outPtr) (i32.shl (local.get $written) (i32.const 4))))
          (i32.store offset=0 (local.get $dst)
            (i32.or (local.get $qDs) (i32.shl (local.get $qDu) (i32.const 16)))
          )
          (i32.store offset=4 (local.get $dst) (i32.reinterpret_f32 (local.get $h32)))
          (i32.store offset=8 (local.get $dst)
            (i32.or (local.get $qYaw) (i32.shl (local.get $qScale) (i32.const 16)))
          )
          (i32.store offset=12 (local.get $dst)
            (i32.or
              (i32.and (local.get $vSlot) (i32.const 255))
              (i32.or
                (i32.shl (i32.and (local.get $qTint) (i32.const 1023)) (i32.const 8))
                (i32.shl (i32.and (local.get $rank12) (i32.const 4095)) (i32.const 18))
              )
            )
          )

          (if (f64.lt (local.get $h) (local.get $minH))
            (then (local.set $minH (local.get $h)))
          )
          (if (f64.gt (local.get $h) (local.get $maxH))
            (then (local.set $maxH (local.get $h)))
          )
          (if (i32.lt_s (local.get $vSlot) (i32.const 32))
            (then
              (local.set $maskLo
                (i32.or (local.get $maskLo) (i32.shl (i32.const 1) (local.get $vSlot)))
              )
            )
            (else
              (local.set $maskHi
                (i32.or
                  (local.get $maskHi)
                  (i32.shl (i32.const 1) (i32.sub (local.get $vSlot) (i32.const 32)))
                )
              )
            )
          )

          (local.set $written (i32.add (local.get $written) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (i32.store offset=24 (local.get $cfg) (local.get $i))
    (i32.store offset=28 (local.get $cfg) (local.get $written))
    (i32.store offset=32 (local.get $cfg) (local.get $maskLo))
    (i32.store offset=36 (local.get $cfg) (local.get $maskHi))
    (f64.store offset=40 (local.get $cfg) (local.get $minH))
    (f64.store offset=48 (local.get $cfg) (local.get $maxH))
    (i32.const 0)
  )

  ;; Interleaves parallel Float32 position/normal/attr arrays -> `[px,py,pz,nx,ny,nz,ax,ay]`
  (func (export "interleave_tree_vertices")
    (param $vertexCount i32)
    (param $normLen i32)
    (param $attrsLen i32)
    (param $posPtr i32)
    (param $normPtr i32)
    (param $attrsPtr i32)
    (param $outPtr i32)
    (result i32)
    (local $i i32)
    (local $p3 i32)
    (local $a2 i32)
    (local $o i32)
    (local $pOff i32)
    (local $nOff i32)
    (local $aOff i32)

    (if
      (i32.and
        (i32.ge_s (local.get $normLen) (i32.mul (local.get $vertexCount) (i32.const 3)))
        (i32.ge_s (local.get $attrsLen) (i32.mul (local.get $vertexCount) (i32.const 2)))
      )
      (then
        (local.set $pOff (local.get $posPtr))
        (local.set $nOff (local.get $normPtr))
        (local.set $aOff (local.get $attrsPtr))
        (local.set $o (local.get $outPtr))
        (local.set $i (i32.const 0))
        (block $fast_done
          (loop $fast_loop
            (br_if $fast_done (i32.ge_s (local.get $i) (local.get $vertexCount)))
            (i32.store offset=0 (local.get $o) (i32.load offset=0 (local.get $pOff)))
            (i32.store offset=4 (local.get $o) (i32.load offset=4 (local.get $pOff)))
            (i32.store offset=8 (local.get $o) (i32.load offset=8 (local.get $pOff)))
            (i32.store offset=12 (local.get $o) (i32.load offset=0 (local.get $nOff)))
            (i32.store offset=16 (local.get $o) (i32.load offset=4 (local.get $nOff)))
            (i32.store offset=20 (local.get $o) (i32.load offset=8 (local.get $nOff)))
            (i32.store offset=24 (local.get $o) (i32.load offset=0 (local.get $aOff)))
            (i32.store offset=28 (local.get $o) (i32.load offset=4 (local.get $aOff)))
            (local.set $pOff (i32.add (local.get $pOff) (i32.const 12)))
            (local.set $nOff (i32.add (local.get $nOff) (i32.const 12)))
            (local.set $aOff (i32.add (local.get $aOff) (i32.const 8)))
            (local.set $o (i32.add (local.get $o) (i32.const 32)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $fast_loop)
          )
        )
        (return (local.get $vertexCount))
      )
    )

    (local.set $i (i32.const 0))
    (block $safe_done
      (loop $safe_loop
        (br_if $safe_done (i32.ge_s (local.get $i) (local.get $vertexCount)))
        (local.set $p3 (i32.mul (local.get $i) (i32.const 3)))
        (local.set $a2 (i32.shl (local.get $i) (i32.const 1)))
        (local.set $o (i32.add (local.get $outPtr) (i32.shl (local.get $i) (i32.const 5))))

        (f32.store offset=0 (local.get $o)
          (f32.load (i32.add (local.get $posPtr) (i32.shl (local.get $p3) (i32.const 2))))
        )
        (f32.store offset=4 (local.get $o)
          (f32.load offset=4 (i32.add (local.get $posPtr) (i32.shl (local.get $p3) (i32.const 2))))
        )
        (f32.store offset=8 (local.get $o)
          (f32.load offset=8 (i32.add (local.get $posPtr) (i32.shl (local.get $p3) (i32.const 2))))
        )

        (f32.store offset=12 (local.get $o)
          (if (result f32) (i32.lt_s (local.get $p3) (local.get $normLen))
            (then (f32.load (i32.add (local.get $normPtr) (i32.shl (local.get $p3) (i32.const 2)))))
            (else (f32.const 0.0))
          )
        )
        (f32.store offset=16 (local.get $o)
          (if (result f32) (i32.lt_s (i32.add (local.get $p3) (i32.const 1)) (local.get $normLen))
            (then (f32.load offset=4 (i32.add (local.get $normPtr) (i32.shl (local.get $p3) (i32.const 2)))))
            (else (f32.const 1.0))
          )
        )
        (f32.store offset=20 (local.get $o)
          (if (result f32) (i32.lt_s (i32.add (local.get $p3) (i32.const 2)) (local.get $normLen))
            (then (f32.load offset=8 (i32.add (local.get $normPtr) (i32.shl (local.get $p3) (i32.const 2)))))
            (else (f32.const 0.0))
          )
        )

        (f32.store offset=24 (local.get $o)
          (if (result f32) (i32.lt_s (local.get $a2) (local.get $attrsLen))
            (then (f32.load (i32.add (local.get $attrsPtr) (i32.shl (local.get $a2) (i32.const 2)))))
            (else (f32.const 0.0))
          )
        )
        (f32.store offset=28 (local.get $o)
          (if (result f32) (i32.lt_s (i32.add (local.get $a2) (i32.const 1)) (local.get $attrsLen))
            (then (f32.load offset=4 (i32.add (local.get $attrsPtr) (i32.shl (local.get $a2) (i32.const 2)))))
            (else (f32.const 0.0))
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $safe_loop)
      )
    )
    (local.get $vertexCount)
  )
)

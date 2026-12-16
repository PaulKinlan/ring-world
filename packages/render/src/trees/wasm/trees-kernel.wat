;; Fixed-width v128 WASM SIMD zero-import WAT/WASM kernel for `packPlantTile` (residency.ts),
;; `interleaveTreeVertices` (meshes.ts), and `selectPlantTilesInto` (residency.ts), <= 4,096 B.
(module
  (memory (export "memory") 2 64)

  ;; Helper: quantizes a pair of f64 lanes `[v0, v1]` via `clamp01(pair * inv) * 65535 -> round`
  ;; and packs `(q0 & 0xffff) | ((q1 & 0xffff) << 16)`. Matches scalar Math.round bit-exact.
  (func $clampU16Pair (param $pair v128) (param $inv v128) (result i32)
    (local $scaled v128)
    (local $fl v128)
    (local $q v128)
    (local.set $scaled
      (f64x2.min
        (v128.const f64x2 65535.0 65535.0)
        (f64x2.max
          (v128.const f64x2 0.0 0.0)
          (f64x2.mul
            (f64x2.mul (local.get $pair) (local.get $inv))
            (v128.const f64x2 65535.0 65535.0)
          )
        )
      )
    )
    (local.set $fl (f64x2.floor (local.get $scaled)))
    (local.set $q
      (i32x4.trunc_sat_f64x2_s_zero
        (v128.bitselect
          (f64x2.add (local.get $fl) (v128.const f64x2 1.0 1.0))
          (local.get $fl)
          (f64x2.ge (f64x2.sub (local.get $scaled) (local.get $fl)) (v128.const f64x2 0.5 0.5))
        )
      )
    )
    (i32.or
      (i32x4.extract_lane 0 (local.get $q))
      (i32.shl (i32x4.extract_lane 1 (local.get $q)) (i32.const 16))
    )
  )

  ;; Resumable tile packer (`packPlantTile`) with fixed-width v128 SIMD validation & quantization.
  ;; Returns `0` when complete, or `1` when requesting `variantSlotOf(reqSpecies, reqVariant)`.
  (func (export "pack_plant_tile_step") (param $cfg i32) (result i32)
    (local $rawCount i32) (local $maxByOut i32) (local $srcPtr i32) (local $outPtr i32)
    (local $lutPtr i32) (local $lutSpCap i32) (local $i i32) (local $written i32)
    (local $maskLo i32) (local $maskHi i32) (local $minH f64) (local $maxH f64)
    (local $hasResolved i32) (local $vSlot i32) (local $so i32)
    (local $spVar v128) (local $fl2 v128) (local $spVarR v128) (local $spR f64) (local $varR f64)
    (local $species i32) (local $variant i32)
    (local $v0 v128) (local $h32 f32) (local $h f64) (local $rawYaw f64) (local $scale f64)
    (local $rawTint f64) (local $yaw f64) (local $wrapped f64) (local $tint f64)
    (local $fl f64) (local $scaled f64) (local $qTint i32) (local $rank12 i32)
    (local $dst i32) (local $invRaw4096 f64) (local $ysVec v128)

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
              (local.set $spVar (f64x2.promote_low_f32x4 (v128.load64_zero offset=20 (local.get $so))))
              (br_if $next
                (i32.eqz
                  (i64x2.all_true
                    (f64x2.lt (f64x2.abs (local.get $spVar)) (v128.const f64x2 inf inf))
                  )
                )
              )

              ;; Vectorized Math.round([spF, varF])
              (local.set $fl2 (f64x2.floor (local.get $spVar)))
              (local.set $spVarR
                (v128.bitselect
                  (f64x2.add (local.get $fl2) (v128.const f64x2 1.0 1.0))
                  (local.get $fl2)
                  (f64x2.ge (f64x2.sub (local.get $spVar) (local.get $fl2)) (v128.const f64x2 0.5 0.5))
                )
              )
              (local.set $spR (f64x2.extract_lane 0 (local.get $spVarR)))
              (local.set $varR (f64x2.extract_lane 1 (local.get $spVarR)))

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

          ;; SIMD finite check across [ds, du, h32, rawYaw] + scalar scale (> 0 & finite)
          (local.set $v0 (v128.load offset=0 (local.get $so)))
          (br_if $next
            (i32.eqz
              (i32x4.all_true (f32x4.lt (f32x4.abs (local.get $v0)) (v128.const f32x4 inf inf inf inf)))
            )
          )
          (local.set $h32 (f32x4.extract_lane 2 (local.get $v0)))
          (local.set $h (f64.promote_f32 (local.get $h32)))
          (local.set $rawYaw (f64.promote_f32 (f32x4.extract_lane 3 (local.get $v0))))
          (local.set $scale (f64.promote_f32 (f32.load offset=16 (local.get $so))))
          (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $scale)) (f64.const inf))))
          (br_if $next (f64.le (local.get $scale) (f64.const 0.0)))

          ;; Fast path when rawYaw in (0, TWO_PI); else exact floorMod parity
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
            (call $clampU16Pair
              (f64x2.promote_low_f32x4 (local.get $v0))
              (v128.const f64x2 0.00390625 0.00390625)
            )
          )
          (i32.store offset=4 (local.get $dst) (i32.reinterpret_f32 (local.get $h32)))
          (local.set $ysVec
            (f64x2.replace_lane 1 (f64x2.splat (local.get $yaw)) (local.get $scale))
          )
          (i32.store offset=8 (local.get $dst)
            (call $clampU16Pair
              (local.get $ysVec)
              (v128.const f64x2 0.15915494309189535 0.0625)
            )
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
  ;; Uses 4-vertex v128 SIMD fast loop (`128 B/iter`) when lengths satisfy bounds, plus scalar tail.
  (func (export "interleave_tree_vertices")
    (param $vertexCount i32)
    (param $normLen i32)
    (param $attrsLen i32)
    (param $posPtr i32)
    (param $normPtr i32)
    (param $attrsPtr i32)
    (param $outPtr i32)
    (result i32)
    (local $i i32) (local $p3 i32) (local $a2 i32) (local $o i32)
    (local $pOff i32) (local $nOff i32) (local $aOff i32) (local $fastEnd4 i32)
    (local $p0 v128) (local $p1 v128) (local $p2 v128)
    (local $n0 v128) (local $n1 v128) (local $n2 v128)
    (local $a0 v128) (local $a1 v128) (local $pv v128) (local $nv v128)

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
        (local.set $fastEnd4 (i32.sub (local.get $vertexCount) (i32.const 3)))

        (block $simd_done
          (loop $simd_loop
            (br_if $simd_done (i32.ge_s (local.get $i) (local.get $fastEnd4)))
            (local.set $p0 (v128.load offset=0 (local.get $pOff)))
            (local.set $p1 (v128.load offset=16 (local.get $pOff)))
            (local.set $p2 (v128.load offset=32 (local.get $pOff)))
            (local.set $n0 (v128.load offset=0 (local.get $nOff)))
            (local.set $n1 (v128.load offset=16 (local.get $nOff)))
            (local.set $n2 (v128.load offset=32 (local.get $nOff)))
            (local.set $a0 (v128.load offset=0 (local.get $aOff)))
            (local.set $a1 (v128.load offset=16 (local.get $aOff)))

            ;; Vertex 0
            (v128.store offset=0 (local.get $o)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 16 17 18 19 (local.get $p0) (local.get $n0))
            )
            (v128.store offset=16 (local.get $o)
              (i8x16.shuffle 4 5 6 7 8 9 10 11 16 17 18 19 20 21 22 23 (local.get $n0) (local.get $a0))
            )

            ;; Vertex 1
            (local.set $pv
              (i8x16.shuffle 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 (local.get $p0) (local.get $p1))
            )
            (v128.store offset=32 (local.get $o)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 28 29 30 31 (local.get $pv) (local.get $n0))
            )
            (v128.store offset=48 (local.get $o)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 24 25 26 27 28 29 30 31 (local.get $n1) (local.get $a0))
            )

            ;; Vertex 2
            (local.set $pv
              (i8x16.shuffle 8 9 10 11 12 13 14 15 16 17 18 19 0 1 2 3 (local.get $p1) (local.get $p2))
            )
            (local.set $nv
              (i8x16.shuffle 8 9 10 11 12 13 14 15 16 17 18 19 0 1 2 3 (local.get $n1) (local.get $n2))
            )
            (v128.store offset=64 (local.get $o)
              (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 16 17 18 19 (local.get $pv) (local.get $nv))
            )
            (v128.store offset=80 (local.get $o)
              (i8x16.shuffle 4 5 6 7 8 9 10 11 16 17 18 19 20 21 22 23 (local.get $nv) (local.get $a1))
            )

            ;; Vertex 3
            (v128.store offset=96 (local.get $o)
              (i8x16.shuffle 4 5 6 7 8 9 10 11 12 13 14 15 20 21 22 23 (local.get $p2) (local.get $n2))
            )
            (v128.store offset=112 (local.get $o)
              (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $n2) (local.get $a1))
            )

            (local.set $pOff (i32.add (local.get $pOff) (i32.const 48)))
            (local.set $nOff (i32.add (local.get $nOff) (i32.const 48)))
            (local.set $aOff (i32.add (local.get $aOff) (i32.const 32)))
            (local.set $o (i32.add (local.get $o) (i32.const 128)))
            (local.set $i (i32.add (local.get $i) (i32.const 4)))
            (br $simd_loop)
          )
        )

        (block $fast_done
          (loop $fast_loop
            (br_if $fast_done (i32.ge_s (local.get $i) (local.get $vertexCount)))
            (i32.store offset=0 (local.get $o) (i32.load offset=0 (local.get $pOff)))
            (i32.store offset=4 (local.get $o) (i32.load offset=4 (local.get $pOff)))
            (i32.store offset=8 (local.get $o) (i32.load offset=8 (local.get $pOff)))
            (i32.store offset=12 (local.get $o) (i32.load offset=0 (local.get $nOff)))
            (i32.store offset=16 (local.get $o) (i32.load offset=4 (local.get $nOff)))
            (i32.store offset=20 (local.get $o) (i32.load offset=8 (local.get $nOff)))
            (i64.store offset=24 (local.get $o) (i64.load offset=0 (local.get $aOff)))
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

  ;; Nearest-first level-2 plant tile culling & insertion sort (`selectPlantTilesInto`) with f64x2 SIMD.
  (func (export "select_plant_tiles") (param $cfg i32) (result i32)
    (local $camTs0 f64) (local $camS f64) (local $camU f64) (local $circ f64) (local $halfW f64)
    (local $maxDistSq f64) (local $cy f64) (local $sy f64) (local $lrNx v128) (local $lrNy v128)
    (local $behindCut f64) (local $camTs2 f64) (local $nAround f64) (local $span f64)
    (local $tuStart f64) (local $tuEnd f64)
    (local $useWedge i32) (local $outCap i32) (local $idxPtr i32) (local $recPtr i32)
    (local $halfCirc f64) (local $tiles0 f64) (local $halfTiles0 f64)
    (local $dts f64) (local $dtsEnd f64) (local $ts f64) (local $tu f64) (local $wrapArg f64)
    (local $count i32) (local $u0 f64) (local $u1 f64)
    (local $rawDt f64) (local $dt f64) (local $dsCenter f64)
    (local $ds0 f64) (local $ds1 f64) (local $du0 f64) (local $du1 f64)
    (local $boxMin v128) (local $boxMax v128) (local $clampSU v128) (local $clampSq v128)
    (local $minDistSq f64) (local $inView i32)
    (local $pBoxMin v128) (local $pBoxMax v128)
    (local $fwdMax f64) (local $lrMax v128)
    (local $farSU v128) (local $farSq v128) (local $distsVec v128) (local $minDistM f64)
    (local $tsVec v128)
    (local $rec i32) (local $i i32) (local $j i32) (local $curIdx i32) (local $prevIdx i32) (local $curDist f64)

    (local.set $camTs0 (f64.load offset=0 (local.get $cfg)))
    (local.set $camS (f64.load offset=8 (local.get $cfg)))
    (local.set $camU (f64.load offset=16 (local.get $cfg)))
    (local.set $circ (f64.load offset=24 (local.get $cfg)))
    (local.set $halfW (f64.load offset=32 (local.get $cfg)))
    (local.set $maxDistSq (f64.load offset=40 (local.get $cfg)))
    (local.set $cy (f64.load offset=48 (local.get $cfg)))
    (local.set $sy (f64.load offset=56 (local.get $cfg)))
    ;; Packed [lNx, rNx] and [lNy, rNy] from cfg f64[8..11] (offsets 64, 72, 80, 88)
    (local.set $lrNx
      (f64x2.replace_lane 1
        (f64x2.splat (f64.load offset=64 (local.get $cfg)))
        (f64.load offset=80 (local.get $cfg))
      )
    )
    (local.set $lrNy
      (f64x2.replace_lane 1
        (f64x2.splat (f64.load offset=72 (local.get $cfg)))
        (f64.load offset=88 (local.get $cfg))
      )
    )
    (local.set $behindCut (f64.load offset=96 (local.get $cfg)))
    (local.set $camTs2 (f64.load offset=104 (local.get $cfg)))
    (local.set $nAround (f64.load offset=112 (local.get $cfg)))
    (local.set $span (f64.load offset=120 (local.get $cfg)))
    (local.set $tuStart (f64.load offset=128 (local.get $cfg)))
    (local.set $tuEnd (f64.load offset=136 (local.get $cfg)))
    (local.set $useWedge (i32.load offset=144 (local.get $cfg)))
    (local.set $outCap (i32.load offset=148 (local.get $cfg)))
    (local.set $idxPtr (i32.load offset=152 (local.get $cfg)))
    (local.set $recPtr (i32.load offset=156 (local.get $cfg)))

    (local.set $halfCirc (f64.mul (local.get $circ) (f64.const 0.5)))
    (local.set $tiles0 (f64.div (local.get $circ) (f64.const 64.0)))
    (local.set $halfTiles0 (f64.mul (local.get $tiles0) (f64.const 0.5)))

    (if (f64.ge (f64.add (f64.mul (local.get $span) (f64.const 2.0)) (f64.const 1.0)) (local.get $nAround))
      (then
        (local.set $dts (f64.const 0.0))
        (local.set $dtsEnd (f64.sub (local.get $nAround) (f64.const 1.0)))
      )
      (else
        (local.set $dts (f64.neg (local.get $span)))
        (local.set $dtsEnd (local.get $span))
      )
    )

    (block $s_done
      (loop $s_loop
        (br_if $s_done (f64.gt (local.get $dts) (local.get $dtsEnd)))
        (local.set $wrapArg (f64.add (local.get $camTs2) (local.get $dts)))
        (local.set $ts
          (f64.sub
            (local.get $wrapArg)
            (f64.mul (f64.floor (f64.div (local.get $wrapArg) (local.get $nAround))) (local.get $nAround))
          )
        )
        (if (f64.lt (local.get $ts) (f64.const 0.0))
          (then (local.set $ts (f64.add (local.get $ts) (local.get $nAround))))
        )
        (if (f64.ge (local.get $ts) (local.get $nAround))
          (then (local.set $ts (f64.const 0.0)))
        )

        ;; Hoist ts circumference wrapping once per s row instead of repeating inside u_loop.
        (local.set $rawDt
          (f64.sub
            (f64.add (f64.mul (local.get $ts) (f64.const 4.0)) (f64.const 2.0))
            (local.get $camTs0)
          )
        )
        (local.set $dt
          (f64.sub
            (local.get $rawDt)
            (f64.mul (f64.trunc (f64.div (local.get $rawDt) (local.get $tiles0))) (local.get $tiles0))
          )
        )
        (if (f64.gt (local.get $dt) (local.get $halfTiles0))
          (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles0))))
          (else
            (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles0)))
              (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles0))))
            )
          )
        )
        (local.set $dsCenter (f64.sub (f64.mul (local.get $dt) (f64.const 64.0)) (local.get $camS)))
        (local.set $dsCenter
          (f64.sub
            (local.get $dsCenter)
            (f64.mul
              (f64.trunc (f64.div (local.get $dsCenter) (local.get $circ)))
              (local.get $circ)
            )
          )
        )
        (if (f64.gt (local.get $dsCenter) (local.get $halfCirc))
          (then (local.set $dsCenter (f64.sub (local.get $dsCenter) (local.get $circ))))
          (else
            (if (f64.le (local.get $dsCenter) (f64.neg (local.get $halfCirc)))
              (then (local.set $dsCenter (f64.add (local.get $dsCenter) (local.get $circ))))
            )
          )
        )
        (local.set $ds0 (f64.sub (local.get $dsCenter) (f64.const 128.0)))
        (local.set $ds1 (f64.add (local.get $dsCenter) (f64.const 128.0)))
        (local.set $tsVec (f64x2.splat (local.get $ts)))

        (local.set $tu (local.get $tuStart))
        (block $u_done
          (loop $u_loop
            (br_if $u_done (f64.gt (local.get $tu) (local.get $tuEnd)))
            (local.set $u0 (f64.mul (local.get $tu) (f64.const 256.0)))
            (local.set $u1 (f64.add (local.get $u0) (f64.const 256.0)))
            (if (i32.and (f64.gt (local.get $u1) (f64.neg (local.get $halfW))) (f64.lt (local.get $u0) (local.get $halfW)))
              (then
                (local.set $du0 (f64.sub (local.get $u0) (local.get $camU)))
                (local.set $du1 (f64.sub (local.get $u1) (local.get $camU)))
                (local.set $boxMin
                  (f64x2.replace_lane 1 (f64x2.splat (local.get $ds0)) (local.get $du0))
                )
                (local.set $boxMax
                  (f64x2.replace_lane 1 (f64x2.splat (local.get $ds1)) (local.get $du1))
                )
                (local.set $clampSU
                  (v128.bitselect
                    (local.get $boxMin)
                    (f64x2.min (v128.const f64x2 0.0 0.0) (local.get $boxMax))
                    (f64x2.gt (local.get $boxMin) (v128.const f64x2 0.0 0.0))
                  )
                )
                (local.set $clampSq (f64x2.mul (local.get $clampSU) (local.get $clampSU)))
                (local.set $minDistSq
                  (f64.add
                    (f64x2.extract_lane 0 (local.get $clampSq))
                    (f64x2.extract_lane 1 (local.get $clampSq))
                  )
                )

                (if (i32.and (f64.le (local.get $minDistSq) (local.get $maxDistSq)) (i32.lt_s (local.get $count) (local.get $outCap)))
                  (then
                    (local.set $farSU
                      (f64x2.max (f64x2.abs (local.get $boxMin)) (f64x2.abs (local.get $boxMax)))
                    )
                    (local.set $farSq (f64x2.mul (local.get $farSU) (local.get $farSU)))
                    (local.set $distsVec
                      (f64x2.sqrt
                        (f64x2.replace_lane 1
                          (f64x2.splat (local.get $minDistSq))
                          (f64.add
                            (f64x2.extract_lane 0 (local.get $farSq))
                            (f64x2.extract_lane 1 (local.get $farSq))
                          )
                        )
                      )
                    )
                    (local.set $minDistM (f64x2.extract_lane 0 (local.get $distsVec)))
                    (local.set $inView (i32.const 1))
                    (if (i32.and (local.get $useWedge) (f64.gt (local.get $minDistM) (f64.const 512.0)))
                      (then
                        (local.set $pBoxMin (f64x2.sub (local.get $boxMin) (v128.const f64x2 36.0 36.0)))
                        (local.set $pBoxMax (f64x2.add (local.get $boxMax) (v128.const f64x2 36.0 36.0)))
                        (local.set $fwdMax
                          (f64.add
                            (f64.mul
                              (select (f64x2.extract_lane 0 (local.get $pBoxMax)) (f64x2.extract_lane 0 (local.get $pBoxMin)) (f64.ge (local.get $cy) (f64.const 0.0)))
                              (local.get $cy)
                            )
                            (f64.mul
                              (select (f64x2.extract_lane 1 (local.get $pBoxMax)) (f64x2.extract_lane 1 (local.get $pBoxMin)) (f64.ge (local.get $sy) (f64.const 0.0)))
                              (local.get $sy)
                            )
                          )
                        )
                        (local.set $lrMax
                          (f64x2.add
                            (f64x2.mul
                              (v128.bitselect
                                (f64x2.splat (f64x2.extract_lane 0 (local.get $pBoxMax)))
                                (f64x2.splat (f64x2.extract_lane 0 (local.get $pBoxMin)))
                                (f64x2.ge (local.get $lrNx) (v128.const f64x2 0.0 0.0))
                              )
                              (local.get $lrNx)
                            )
                            (f64x2.mul
                              (v128.bitselect
                                (f64x2.splat (f64x2.extract_lane 1 (local.get $pBoxMax)))
                                (f64x2.splat (f64x2.extract_lane 1 (local.get $pBoxMin)))
                                (f64x2.ge (local.get $lrNy) (v128.const f64x2 0.0 0.0))
                              )
                              (local.get $lrNy)
                            )
                          )
                        )
                        (if
                          (i32.or
                            (f64.lt (local.get $fwdMax) (local.get $behindCut))
                            (v128.any_true (f64x2.lt (local.get $lrMax) (v128.const f64x2 0.0 0.0)))
                          )
                          (then (local.set $inView (i32.const 0)))
                        )
                      )
                    )

                    (local.set $rec (i32.add (local.get $recPtr) (i32.mul (local.get $count) (i32.const 56))))
                    (v128.store offset=0 (local.get $rec) (local.get $boxMin))
                    (v128.store offset=16 (local.get $rec) (local.get $distsVec))
                    (v128.store offset=32 (local.get $rec)
                      (f64x2.replace_lane 1 (local.get $tsVec) (local.get $tu))
                    )
                    (i32.store offset=48 (local.get $rec) (local.get $inView))
                    (i32.store (i32.add (local.get $idxPtr) (i32.shl (local.get $count) (i32.const 2))) (local.get $count))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                  )
                )
              )
            )
            (local.set $tu (f64.add (local.get $tu) (f64.const 1.0)))
            (br $u_loop)
          )
        )
        (local.set $dts (f64.add (local.get $dts) (f64.const 1.0)))
        (br $s_loop)
      )
    )

    ;; Stable insertion sort on idx[0..count) by record.minDistM (offset=16).
    (local.set $i (i32.const 1))
    (block $sort_done
      (loop $sort_outer
        (br_if $sort_done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $curIdx (i32.load (i32.add (local.get $idxPtr) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $curDist (f64.load offset=16 (i32.add (local.get $recPtr) (i32.mul (local.get $curIdx) (i32.const 56)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $sort_in_done
          (loop $sort_inner
            (br_if $sort_in_done (i32.lt_s (local.get $j) (i32.const 0)))
            (local.set $prevIdx (i32.load (i32.add (local.get $idxPtr) (i32.shl (local.get $j) (i32.const 2)))))
            (br_if $sort_in_done
              (f64.le
                (f64.load offset=16 (i32.add (local.get $recPtr) (i32.mul (local.get $prevIdx) (i32.const 56))))
                (local.get $curDist)
              )
            )
            (i32.store
              (i32.add (local.get $idxPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2)))
              (local.get $prevIdx)
            )
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $sort_inner)
          )
        )
        (i32.store (i32.add (local.get $idxPtr) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2))) (local.get $curIdx))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $sort_outer)
      )
    )

    (local.get $count)
  )
)

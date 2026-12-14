;; Hand-written zero-import v128 SIMD WAT/WASM kernel for synchronous 3D cave SDF & column evaluation
;; (issue #1387, Wave 45-D #5886). Strictly <= 4,096 bytes with ZERO external WASM imports so
;; `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node with 0-ULP parity.
;;
;; Linear memory layout:
;;   0..23   : evalCaveSample outputs when carveM > 0:
;;               0  (i32) outKind (0=none,1=tunnel,2=cavern,3=sinkhole,4=undercroft,5=starwell)
;;               4  (i32) outTheme (0=root-hall,1=ember-tube,2=ice-hollow,3=sea-cave,4=slot-cave,5=undercroft)
;;               8  (i32) outFlooded (0|1)
;;               16 (f64) outSkylight
;;   32..79  : Column scalars:
;;               32 (f64) waterLevelM, 40 halfWidthM, 48 u, 56 absU, 64 distS, 72 distU
;;   80..159 : Cavern grid + 16-byte aligned Z-plane cache (struct at 128)
;;   160..271: Tunnel grid + 16-byte aligned Z-plane caches (A at 208, B at 240)
;;   288..367: Mod grid + 16-byte aligned Z-plane cache (struct at 336)
;;   368..423: Entrance hit (368 hasEnt, 372 isStarwell, 376 entTheme, 384 radius, 392 topHM, 400 bottomHM, 408 depthM, 416 distHoriz)
;;   432..463: Province profile (432 hasProvince, 436 colTheme, 440 tunnelGain, 448 cavernGain, 456 vertStretch)
;;   4096+   : f64 density output buffer for `evalCaveColumnDensities` (16-byte aligned)
(module
  (memory (export "mem") 2 256)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.lt (local.get $x) (local.get $lo))
      (then (local.get $lo))
      (else
        (if (result f64) (f64.gt (local.get $x) (local.get $hi))
          (then (local.get $hi))
          (else (local.get $x))
        )
      )
    )
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0))) (f64.const 0) (f64.const 1))
    )
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t))))
  )

  (func $smoothstepx2 (param $e0 v128) (param $invSpan v128) (param $x v128) (result v128)
    (local $t v128)
    (local.set $t
      (f64x2.min
        (f64x2.splat (f64.const 1))
        (f64x2.max (f64x2.splat (f64.const 0)) (f64x2.div (f64x2.sub (local.get $x) (local.get $e0)) (local.get $invSpan)))
      )
    )
    (f64x2.mul
      (f64x2.mul (local.get $t) (local.get $t))
      (f64x2.sub (f64x2.splat (f64.const 3)) (f64x2.mul (f64x2.splat (f64.const 2)) (local.get $t)))
    )
  )

  (func $fade5 (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add (f64.mul (local.get $t) (f64.sub (f64.mul (local.get $t) (f64.const 6)) (f64.const 15))) (f64.const 10))
    )
  )

  (func $fade5x2 (param $t v128) (result v128)
    (f64x2.mul
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64x2.add
        (f64x2.mul (local.get $t) (f64x2.sub (f64x2.mul (local.get $t) (f64x2.splat (f64.const 6))) (f64x2.splat (f64.const 15))))
        (f64x2.splat (f64.const 10))
      )
    )
  )

  ;; Vectorized 4-corner xxHash32 avalanche + 2x f64x2 X-interpolation + scalar Y-interpolation (0-ULP exact).
  (func $evalNoisePlaneY (param $va v128) (param $z i32) (param $vUx v128) (param $uy f64) (result f64)
    (local $vh v128)
    (local $vScale v128)
    (local $vOne v128)
    (local $vLo v128)
    (local $vHi v128)
    (local $vC0 v128)
    (local $vX v128)
    (local $x0 f64)
    (local $x1 f64)

    (local.set $vh (i32x4.add (local.get $va) (i32x4.splat (local.get $z))))
    (local.set $vh (i32x4.mul (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $vh (i32x4.mul (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (local.set $vh (v128.xor (local.get $vh) (i32x4.shr_u (local.get $vh) (i32.const 16))))

    (local.set $vScale (f64x2.splat (f64.const 4.6566128741615948e-10)))
    (local.set $vOne (f64x2.splat (f64.const 1)))
    (local.set $vLo (f64x2.sub (f64x2.mul (f64x2.convert_low_i32x4_u (local.get $vh)) (local.get $vScale)) (local.get $vOne)))
    (local.set $vHi (f64x2.sub (f64x2.mul (f64x2.convert_low_i32x4_u (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $vh) (local.get $vh))) (local.get $vScale)) (local.get $vOne)))

    (local.set $vC0 (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $vLo) (local.get $vHi)))
    (local.set $vX
      (f64x2.add
        (local.get $vC0)
        (f64x2.mul
          (local.get $vUx)
          (f64x2.sub (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $vLo) (local.get $vHi)) (local.get $vC0))
        )
      )
    )
    (local.set $x0 (f64x2.extract_lane 0 (local.get $vX)))
    (local.set $x1 (f64x2.extract_lane 1 (local.get $vX)))
    (f64.add (local.get $x0) (f64.mul (local.get $uy) (f64.sub (local.get $x1) (local.get $x0))))
  )

  ;; Populates Z-plane cache (valid, iz0f, [y0v, y1v]) and returns [y0v, y1v] as f64x2.
  (func $fillPlaneCache (param $gridPtr i32) (param $cachePtr i32) (param $seed i32) (param $iz0f f64) (result v128)
    (local $ix0 f64)
    (local $ix1f f64)
    (local $k0 i64)
    (local $k1 i64)
    (local $ix0Hi i32)
    (local $ix1Hi i32)
    (local $sx0 i32)
    (local $sx1 i32)
    (local $iy0i i32)
    (local $iz0i i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $va v128)
    (local $vUx v128)
    (local $uy f64)
    (local $vY v128)

    (local.set $ix0 (f64.load (local.get $gridPtr)))
    (local.set $ix1f
      (if (result f64) (f64.ge (f64.add (local.get $ix0) (f64.const 1)) (f64.load offset=32 (local.get $gridPtr)))
        (then (f64.const 0))
        (else (f64.add (local.get $ix0) (f64.const 1)))
      )
    )
    (local.set $k0 (i64.trunc_f64_u (local.get $ix0)))
    (local.set $k1 (i64.trunc_f64_u (local.get $ix1f)))
    (local.set $ix0Hi (i32.wrap_i64 (i64.shr_u (local.get $k0) (i64.const 32))))
    (local.set $ix1Hi (i32.wrap_i64 (i64.shr_u (local.get $k1) (i64.const 32))))
    (local.set $sx0
      (i32.add
        (if (result i32) (i32.eqz (local.get $ix0Hi)) (then (local.get $seed)) (else (i32.xor (local.get $seed) (i32.mul (local.get $ix0Hi) (i32.const 0x9e3779b1)))))
        (i32.mul (i32.wrap_i64 (local.get $k0)) (i32.const 0x85ebca77))
      )
    )
    (local.set $sx1
      (i32.add
        (if (result i32) (i32.eqz (local.get $ix1Hi)) (then (local.get $seed)) (else (i32.xor (local.get $seed) (i32.mul (local.get $ix1Hi) (i32.const 0x9e3779b1)))))
        (i32.mul (i32.wrap_i64 (local.get $k1)) (i32.const 0x85ebca77))
      )
    )

    (local.set $iy0i (i32.trunc_f64_s (f64.load offset=16 (local.get $gridPtr))))
    (local.set $iz0i (i32.trunc_f64_s (local.get $iz0f)))
    (local.set $y0 (i32.mul (local.get $iy0i) (i32.const 0xc2b2ae3d)))
    (local.set $y1 (i32.mul (i32.add (local.get $iy0i) (i32.const 1)) (i32.const 0xc2b2ae3d)))

    (local.set $va
      (i32x4.add
        (i32x4.replace_lane 3 (i32x4.replace_lane 1 (i32x4.splat (local.get $sx0)) (local.get $sx1)) (local.get $sx1))
        (i32x4.replace_lane 3 (i32x4.replace_lane 2 (i32x4.splat (local.get $y0)) (local.get $y1)) (local.get $y1))
      )
    )
    (local.set $vUx (f64x2.splat (call $fade5 (f64.load offset=8 (local.get $gridPtr)))))
    (local.set $uy (call $fade5 (f64.load offset=24 (local.get $gridPtr))))
    (local.set $vY
      (f64x2.replace_lane 1
        (f64x2.splat (call $evalNoisePlaneY (local.get $va) (i32.mul (local.get $iz0i) (i32.const 0x27d4eb2f)) (local.get $vUx) (local.get $uy)))
        (call $evalNoisePlaneY (local.get $va) (i32.mul (i32.add (local.get $iz0i) (i32.const 1)) (i32.const 0x27d4eb2f)) (local.get $vUx) (local.get $uy))
      )
    )
    (i32.store (local.get $cachePtr) (i32.const 1))
    (f64.store offset=8 (local.get $cachePtr) (local.get $iz0f))
    (v128.store offset=16 (local.get $cachePtr) (local.get $vY))
    (local.get $vY)
  )

  (func $getPlaneY (param $gridPtr i32) (param $cachePtr i32) (param $seed i32) (param $iz0f f64) (result v128)
    (if
      (i32.and
        (i32.ne (i32.load (local.get $cachePtr)) (i32.const 0))
        (f64.eq (local.get $iz0f) (f64.load offset=8 (local.get $cachePtr)))
      )
      (then (return (v128.load offset=16 (local.get $cachePtr))))
    )
    (call $fillPlaneCache (local.get $gridPtr) (local.get $cachePtr) (local.get $seed) (local.get $iz0f))
  )

  (func $evalNoise3Cached (param $gridPtr i32) (param $cachePtr i32) (param $seed i32) (param $hz f64) (result f64)
    (local $iz0f f64)
    (local $vY v128)
    (local $y0v f64)
    (local.set $iz0f (f64.floor (local.get $hz)))
    (local.set $vY (call $getPlaneY (local.get $gridPtr) (local.get $cachePtr) (local.get $seed) (local.get $iz0f)))
    (local.set $y0v (f64x2.extract_lane 0 (local.get $vY)))
    (f64.add (local.get $y0v) (f64.mul (call $fade5 (f64.sub (local.get $hz) (local.get $iz0f))) (f64.sub (f64x2.extract_lane 1 (local.get $vY)) (local.get $y0v))))
  )

  ;; Evaluates 2 adjacent Z heights in one SIMD pass when both share the same Z lattice plane (~95% of pairs).
  (func $evalNoise3Pair (param $gridPtr i32) (param $cachePtr i32) (param $seed i32) (param $vHz v128) (result v128)
    (local $vIz v128)
    (local $iz0 f64)
    (local $vY v128)
    (local $vY0 v128)
    (local.set $vIz (f64x2.floor (local.get $vHz)))
    (local.set $iz0 (f64x2.extract_lane 0 (local.get $vIz)))
    (if (f64.eq (local.get $iz0) (f64x2.extract_lane 1 (local.get $vIz)))
      (then
        (local.set $vY (call $getPlaneY (local.get $gridPtr) (local.get $cachePtr) (local.get $seed) (local.get $iz0)))
        (local.set $vY0 (f64x2.splat (f64x2.extract_lane 0 (local.get $vY))))
        (return
          (f64x2.add
            (local.get $vY0)
            (f64x2.mul
              (call $fade5x2 (f64x2.sub (local.get $vHz) (local.get $vIz)))
              (f64x2.sub (f64x2.splat (f64x2.extract_lane 1 (local.get $vY))) (local.get $vY0))
            )
          )
        )
      )
    )
    (f64x2.replace_lane 1
      (f64x2.splat (call $evalNoise3Cached (local.get $gridPtr) (local.get $cachePtr) (local.get $seed) (f64x2.extract_lane 0 (local.get $vHz))))
      (call $evalNoise3Cached (local.get $gridPtr) (local.get $cachePtr) (local.get $seed) (f64x2.extract_lane 1 (local.get $vHz)))
    )
  )

  ;; Evaluates cave SDF at (h, surfaceH, foundationH) for current column header in memory.
  (func $evalCaveSample (export "evalCaveSample")
    (param $h f64)
    (param $surfaceH f64)
    (param $foundationH f64)
    (result f64)

    (local $floorH f64)
    (local $floorDist f64)
    (local $surfDist f64)
    (local $cover f64)
    (local $bestCarve f64)
    (local $bestKind i32)
    (local $bestTheme i32)
    (local $skylight f64)
    (local $isStarwell i32)
    (local $effR f64)
    (local $mod f64)
    (local $shaftCarve f64)
    (local $hFrac f64)
    (local $rFrac f64)
    (local $distS f64)
    (local $distU f64)
    (local $underCarve f64)
    (local $clearH f64)
    (local $clearV f64)
    (local $cSide f64)
    (local $botEnv f64)
    (local $topEnv f64)
    (local $envelope f64)
    (local $tunGain f64)
    (local $cavGain f64)
    (local $vStretch f64)
    (local $colTheme i32)
    (local $naturalCarve f64)
    (local $naturalKind i32)
    (local $cavVal f64)
    (local $cavThresh f64)
    (local $tunHz f64)
    (local $tunThresh f64)
    (local $n1 f64)
    (local $n2 f64)
    (local $rSq f64)
    (local $tunCarve f64)

    (local.set $floorH (f64.add (local.get $foundationH) (f64.const 0.5)))
    (local.set $floorDist (f64.sub (local.get $h) (local.get $floorH)))
    (if (f64.le (local.get $floorDist) (f64.const 0)) (then (return (f64.const 0))))

    (local.set $bestCarve (f64.const 0))
    (local.set $bestKind (i32.const 0))
    (local.set $bestTheme (i32.const 0))
    (local.set $skylight (f64.const 0))

    ;; 1. Parent-owned sinkhole / mouth / starwell shaft.
    (if (i32.ne (i32.load (i32.const 368)) (i32.const 0))
      (then
        (if (i32.and (f64.le (local.get $h) (f64.load (i32.const 392))) (f64.ge (local.get $h) (f64.load (i32.const 400))))
          (then
            (local.set $isStarwell (i32.load (i32.const 372)))
            (local.set $effR (f64.load (i32.const 384)))
            (if (i32.eqz (local.get $isStarwell))
              (then
                (local.set $mod (call $evalNoise3Cached (i32.const 288) (i32.const 336) (i32.load (i32.const 328)) (f64.mul (local.get $h) (f64.const 0.0625))))
                (local.set $effR (f64.mul (local.get $effR) (f64.add (f64.const 0.88) (f64.mul (f64.const 0.12) (local.get $mod)))))
              )
            )
            (local.set $shaftCarve
              (f64.min
                (f64.sub (local.get $effR) (f64.load (i32.const 416)))
                (f64.min
                  (f64.sub (f64.load (i32.const 392)) (local.get $h))
                  (if (result f64) (i32.ne (local.get $isStarwell) (i32.const 0))
                    (then (f64.mul (local.get $floorDist) (f64.const 2)))
                    (else (f64.sub (local.get $h) (f64.load (i32.const 400))))
                  )
                )
              )
            )
            (if (f64.gt (local.get $shaftCarve) (f64.const 0))
              (then
                (local.set $bestCarve (local.get $shaftCarve))
                (local.set $bestKind (if (result i32) (i32.ne (local.get $isStarwell) (i32.const 0)) (then (i32.const 5)) (else (i32.const 3))))
                (local.set $bestTheme (i32.load (i32.const 376)))
                (local.set $hFrac (call $clamp (f64.sub (f64.const 1) (f64.div (f64.sub (f64.load (i32.const 392)) (local.get $h)) (f64.max (f64.const 12) (f64.mul (f64.load (i32.const 408)) (f64.const 1.25))))) (f64.const 0.25) (f64.const 1)))
                (local.set $rFrac (call $clamp (f64.sub (f64.const 1) (f64.mul (f64.const 0.5) (f64.div (f64.load (i32.const 416)) (f64.max (f64.const 1) (local.get $effR))))) (f64.const 0) (f64.const 1)))
                (local.set $skylight (call $clamp (f64.mul (local.get $hFrac) (local.get $rFrac)) (f64.const 0.15) (f64.const 1)))
              )
            )
          )
        )
      )
    )

    ;; 2. Above surfaceH - 8 m outside entrances is solid surface skin.
    (local.set $surfDist (f64.sub (local.get $surfaceH) (local.get $h)))
    (block $done
      (br_if $done (f64.le (local.get $surfDist) (f64.const 8)))
      (local.set $cover (f64.sub (local.get $surfaceH) (local.get $floorH)))

      ;; 3. Orthogonal builders' undercroft.
      (local.set $distS (f64.load (i32.const 64)))
      (local.set $distU (f64.load (i32.const 72)))
      (if
        (i32.and
          (i32.and (f64.ge (local.get $cover) (f64.const 13)) (f64.lt (local.get $floorDist) (f64.const 6)))
          (i32.and (f64.le (f64.load (i32.const 56)) (f64.mul (f64.load (i32.const 40)) (f64.const 0.9))) (i32.or (f64.lt (local.get $distS) (f64.const 5)) (f64.lt (local.get $distU) (f64.const 5))))
        )
        (then
          (local.set $underCarve (f64.const 0))
          (if (i32.and (f64.lt (local.get $distS) (f64.const 5)) (f64.lt (local.get $distU) (f64.const 5)))
            (then
              (local.set $clearH (f64.min (f64.sub (f64.const 5) (local.get $distS)) (f64.sub (f64.const 5) (local.get $distU))))
              (local.set $clearV (f64.min (local.get $floorDist) (f64.sub (f64.const 6) (local.get $floorDist))))
              (if (i32.and (f64.gt (local.get $clearH) (f64.const 0)) (f64.gt (local.get $clearV) (f64.const 0)))
                (then (local.set $underCarve (f64.min (local.get $clearH) (local.get $clearV))))
              )
            )
          )
          (if (f64.lt (local.get $floorDist) (f64.const 5))
            (then
              (local.set $clearV (f64.min (local.get $floorDist) (f64.sub (f64.const 5) (local.get $floorDist))))
              (if (f64.lt (local.get $distS) (f64.const 3))
                (then
                  (local.set $cSide (f64.min (f64.sub (f64.const 3) (local.get $distS)) (local.get $clearV)))
                  (if (f64.gt (local.get $cSide) (local.get $underCarve)) (then (local.set $underCarve (local.get $cSide))))
                )
              )
              (if (f64.lt (local.get $distU) (f64.const 3))
                (then
                  (local.set $cSide (f64.min (f64.sub (f64.const 3) (local.get $distU)) (local.get $clearV)))
                  (if (f64.gt (local.get $cSide) (local.get $underCarve)) (then (local.set $underCarve (local.get $cSide))))
                )
              )
            )
          )
          (if (f64.gt (local.get $underCarve) (local.get $bestCarve))
            (then
              (local.set $bestCarve (local.get $underCarve))
              (local.set $bestKind (i32.const 4))
              (local.set $bestTheme (i32.const 5))
            )
          )
        )
      )

      ;; 4. Natural caverns & winding tunnels.
      (local.set $botEnv (if (result f64) (f64.ge (local.get $floorDist) (f64.const 6)) (then (f64.const 1)) (else (call $smoothstep (f64.const 0) (f64.const 6) (local.get $floorDist)))))
      (local.set $topEnv (if (result f64) (f64.ge (local.get $surfDist) (f64.const 14)) (then (f64.const 1)) (else (call $smoothstep (f64.const 8) (f64.const 14) (local.get $surfDist)))))
      (local.set $envelope (f64.min (local.get $botEnv) (local.get $topEnv)))
      (br_if $done (f64.le (local.get $envelope) (f64.const 0)))

      (if (i32.eqz (i32.load (i32.const 432))) (then (return (f64.const -1))))

      (local.set $tunGain (f64.load (i32.const 440)))
      (local.set $cavGain (f64.load (i32.const 448)))
      (local.set $vStretch (f64.load (i32.const 456)))
      (local.set $colTheme (i32.load (i32.const 436)))
      (local.set $naturalCarve (f64.const 0))
      (local.set $naturalKind (i32.const 0))

      (if (f64.ge (local.get $cover) (f64.const 40))
        (then
          (local.set $cavVal (call $evalNoise3Cached (i32.const 80) (i32.const 128) (i32.load (i32.const 120)) (f64.div (local.get $h) (f64.mul (f64.const 80) (f64.max (f64.const 0.7) (local.get $vStretch))))))
          (local.set $cavThresh (f64.sub (f64.const 0.36) (f64.mul (f64.const 0.08) (f64.sub (local.get $cavGain) (f64.const 1)))))
          (if (f64.gt (local.get $cavVal) (local.get $cavThresh))
            (then
              (local.set $naturalCarve (f64.mul (f64.mul (f64.mul (f64.sub (local.get $cavVal) (local.get $cavThresh)) (f64.const 72)) (local.get $envelope)) (local.get $cavGain)))
              (local.set $naturalKind (i32.const 2))
            )
          )
        )
      )

      (local.set $tunHz (f64.div (local.get $h) (f64.mul (f64.const 28) (local.get $vStretch))))
      (local.set $tunThresh (call $clamp (f64.mul (f64.const 0.19) (local.get $tunGain)) (f64.const 0.06) (f64.const 0.28)))
      (local.set $n1 (call $evalNoise3Cached (i32.const 160) (i32.const 208) (i32.load (i32.const 200)) (local.get $tunHz)))
      (if (f64.lt (f64.abs (local.get $n1)) (local.get $tunThresh))
        (then
          (local.set $n2 (call $evalNoise3Cached (i32.const 160) (i32.const 240) (i32.load (i32.const 204)) (local.get $tunHz)))
          (local.set $rSq (f64.add (f64.mul (local.get $n1) (local.get $n1)) (f64.mul (local.get $n2) (local.get $n2))))
          (if (f64.lt (local.get $rSq) (f64.mul (local.get $tunThresh) (local.get $tunThresh)))
            (then
              (local.set $tunCarve (f64.mul (f64.mul (f64.sub (local.get $tunThresh) (f64.sqrt (local.get $rSq))) (f64.const 36)) (local.get $envelope)))
              (if (f64.gt (local.get $tunCarve) (local.get $naturalCarve))
                (then (local.set $naturalCarve (local.get $tunCarve)) (local.set $naturalKind (i32.const 1)))
              )
            )
          )
        )
      )

      (if (f64.gt (local.get $naturalCarve) (f64.const 0))
        (then
          (local.set $mod (call $evalNoise3Cached (i32.const 288) (i32.const 336) (i32.load (i32.const 328)) (f64.mul (local.get $h) (f64.const 0.0625))))
          (local.set $naturalCarve (f64.max (f64.const 0) (f64.add (local.get $naturalCarve) (f64.mul (f64.mul (local.get $mod) (f64.const 0.9)) (local.get $envelope)))))
          (if (f64.gt (local.get $naturalCarve) (local.get $bestCarve))
            (then
              (local.set $bestCarve (local.get $naturalCarve))
              (local.set $bestKind (local.get $naturalKind))
              (local.set $bestTheme
                (if (result i32)
                  (i32.and (f64.lt (local.get $floorDist) (f64.const 12)) (i32.and (f64.ge (local.get $cover) (f64.const 90)) (i32.ne (local.get $colTheme) (i32.const 5))))
                  (then (i32.const 1))
                  (else (local.get $colTheme))
                )
              )
            )
          )
        )
      )
    )

    (if (f64.gt (local.get $bestCarve) (f64.const 0))
      (then
        (i32.store (i32.const 0) (local.get $bestKind))
        (i32.store (i32.const 4) (local.get $bestTheme))
        (i32.store (i32.const 8) (f64.lt (local.get $h) (f64.load (i32.const 32))))
        (f64.store (i32.const 16) (local.get $skylight))
        (return (local.get $bestCarve))
      )
    )
    (f64.const 0)
  )

  (func $storeScalarDensity (param $h f64) (param $surfaceH f64) (param $foundationH f64) (param $addr i32)
    (local $carveM f64)
    (local $baseD f64)
    (local $comb f64)
    (local.set $carveM (call $evalCaveSample (local.get $h) (local.get $surfaceH) (local.get $foundationH)))
    (local.set $baseD (f64.sub (local.get $surfaceH) (local.get $h)))
    (local.set $comb (if (result f64) (f64.gt (local.get $carveM) (f64.const 0)) (then (f64.min (local.get $baseD) (f64.neg (local.get $carveM)))) (else (local.get $baseD))))
    (f64.store (local.get $addr) (call $clamp (local.get $comb) (f64.const -2) (f64.const 2)))
  )

  ;; Batch 2-voxel f64x2 SIMD vertical column density evaluator (0-ULP identical to caveSampleInto + applyCavesToDensity).
  (func (export "evalCaveColumnDensities")
    (param $hStart f64)
    (param $count i32)
    (param $surfaceH f64)
    (param $foundationH f64)
    (param $outPtr i32)
    (local $lh i32)
    (local $pairLim i32)
    (local $hasEnt i32)
    (local $underElig i32)
    (local $hasProv i32)
    (local $hasCav i32)
    (local $cavSeed i32)
    (local $tunSeedA i32)
    (local $tunSeedB i32)
    (local $modSeed i32)
    (local $floorH f64)
    (local $cover f64)

    (local $vZero v128)
    (local $vNeg2 v128)
    (local $vPos2 v128)
    (local $vSix v128)
    (local $vEight v128)
    (local $vSurfH v128)
    (local $vFloorH v128)
    (local $vCavScaleZ v128)
    (local $vCavThresh v128)
    (local $vCavScale v128)
    (local $vTunScaleZ v128)
    (local $vTunThresh v128)
    (local $vTunThreshSq v128)
    (local $vH v128)
    (local $vStep2 v128)
    (local $vBaseD v128)
    (local $vFloorD v128)
    (local $vEnv v128)
    (local $vNatCarve v128)
    (local $vCavVal v128)
    (local $vMask v128)
    (local $vTunHz v128)
    (local $vN1 v128)
    (local $vN2 v128)
    (local $vRSq v128)
    (local $vTunCarve v128)
    (local $vMod v128)
    (local $vComb v128)
    (local $addr i32)

    (local.set $floorH (f64.add (local.get $foundationH) (f64.const 0.5)))
    (local.set $cover (f64.sub (local.get $surfaceH) (local.get $floorH)))
    (local.set $hasEnt (i32.load (i32.const 368)))
    (local.set $hasProv (i32.load (i32.const 432)))
    (local.set $underElig
      (i32.and
        (i32.and (f64.ge (local.get $cover) (f64.const 13)) (f64.le (f64.load (i32.const 56)) (f64.mul (f64.load (i32.const 40)) (f64.const 0.9))))
        (i32.or (f64.lt (f64.load (i32.const 64)) (f64.const 5)) (f64.lt (f64.load (i32.const 72)) (f64.const 5)))
      )
    )

    (local.set $vZero (f64x2.splat (f64.const 0)))
    (local.set $vNeg2 (f64x2.splat (f64.const -2)))
    (local.set $vPos2 (f64x2.splat (f64.const 2)))
    (local.set $vSix (f64x2.splat (f64.const 6)))
    (local.set $vEight (f64x2.splat (f64.const 8)))
    (local.set $vSurfH (f64x2.splat (local.get $surfaceH)))
    (local.set $vFloorH (f64x2.splat (local.get $floorH)))
    (local.set $vStep2 (local.get $vPos2))

    (local.set $hasCav (f64.ge (local.get $cover) (f64.const 40)))
    (local.set $vCavScaleZ (f64x2.splat (f64.mul (f64.const 80) (f64.max (f64.const 0.7) (f64.load (i32.const 456))))))
    (local.set $vCavThresh (f64x2.splat (f64.sub (f64.const 0.36) (f64.mul (f64.const 0.08) (f64.sub (f64.load (i32.const 448)) (f64.const 1))))))
    (local.set $vCavScale (f64x2.splat (f64.load (i32.const 448))))
    (local.set $vTunScaleZ (f64x2.splat (f64.mul (f64.const 28) (f64.load (i32.const 456)))))
    (local.set $vTunThresh (f64x2.splat (call $clamp (f64.mul (f64.const 0.19) (f64.load (i32.const 440))) (f64.const 0.06) (f64.const 0.28))))
    (local.set $vTunThreshSq (f64x2.mul (local.get $vTunThresh) (local.get $vTunThresh)))
    (local.set $cavSeed (i32.load (i32.const 120)))
    (local.set $tunSeedA (i32.load (i32.const 200)))
    (local.set $tunSeedB (i32.load (i32.const 204)))
    (local.set $modSeed (i32.load (i32.const 328)))

    (local.set $pairLim (i32.and (local.get $count) (i32.const -2)))
    (local.set $vH (f64x2.add (f64x2.splat (local.get $hStart)) (v128.const f64x2 0.0 1.0)))
    (local.set $lh (i32.const 0))

    (loop $pairLoop
      (if (i32.lt_s (local.get $lh) (local.get $pairLim))
        (then
          (local.set $addr (i32.add (local.get $outPtr) (i32.shl (local.get $lh) (i32.const 3))))
          (local.set $vBaseD (f64x2.sub (local.get $vSurfH) (local.get $vH)))
          (local.set $vFloorD (f64x2.sub (local.get $vH) (local.get $vFloorH)))

          (if
            (i32.and
              (i32.eqz (local.get $hasEnt))
              (i32.or (f64.le (f64x2.extract_lane 1 (local.get $vFloorD)) (f64.const 0)) (f64.le (f64x2.extract_lane 0 (local.get $vBaseD)) (f64.const 8)))
            )
            (then
              (v128.store (local.get $addr) (f64x2.max (local.get $vNeg2) (f64x2.min (local.get $vPos2) (local.get $vBaseD))))
            )
            (else
              (if
                (i32.and
                  (i32.and (i32.eqz (local.get $hasEnt)) (local.get $hasProv))
                  (i32.and
                    (i32.or (i32.eqz (local.get $underElig)) (f64.ge (f64x2.extract_lane 0 (local.get $vFloorD)) (f64.const 6)))
                    (i32.and (f64.gt (f64x2.extract_lane 0 (local.get $vFloorD)) (f64.const 0)) (f64.gt (f64x2.extract_lane 1 (local.get $vBaseD)) (f64.const 8)))
                  )
                )
                (then
                  (local.set $vEnv
                    (f64x2.min
                      (call $smoothstepx2 (local.get $vZero) (local.get $vSix) (local.get $vFloorD))
                      (call $smoothstepx2 (local.get $vEight) (local.get $vSix) (local.get $vBaseD))
                    )
                  )
                  (local.set $vNatCarve (local.get $vZero))
                  (if (local.get $hasCav)
                    (then
                      (local.set $vCavVal (call $evalNoise3Pair (i32.const 80) (i32.const 128) (local.get $cavSeed) (f64x2.div (local.get $vH) (local.get $vCavScaleZ))))
                      (local.set $vMask (f64x2.gt (local.get $vCavVal) (local.get $vCavThresh)))
                      (if (i64x2.bitmask (local.get $vMask))
                        (then
                          (local.set $vNatCarve
                            (v128.bitselect
                              (f64x2.mul (f64x2.mul (f64x2.mul (f64x2.sub (local.get $vCavVal) (local.get $vCavThresh)) (f64x2.splat (f64.const 72))) (local.get $vEnv)) (local.get $vCavScale))
                              (local.get $vZero)
                              (local.get $vMask)
                            )
                          )
                        )
                      )
                    )
                  )

                  (local.set $vTunHz (f64x2.div (local.get $vH) (local.get $vTunScaleZ)))
                  (local.set $vN1 (call $evalNoise3Pair (i32.const 160) (i32.const 208) (local.get $tunSeedA) (local.get $vTunHz)))
                  (local.set $vMask (f64x2.lt (f64x2.abs (local.get $vN1)) (local.get $vTunThresh)))
                  (if (i64x2.bitmask (local.get $vMask))
                    (then
                      (local.set $vN2 (call $evalNoise3Pair (i32.const 160) (i32.const 240) (local.get $tunSeedB) (local.get $vTunHz)))
                      (local.set $vRSq (f64x2.add (f64x2.mul (local.get $vN1) (local.get $vN1)) (f64x2.mul (local.get $vN2) (local.get $vN2))))
                      (local.set $vMask (v128.and (local.get $vMask) (f64x2.lt (local.get $vRSq) (local.get $vTunThreshSq))))
                      (if (i64x2.bitmask (local.get $vMask))
                        (then
                          (local.set $vTunCarve
                            (f64x2.mul (f64x2.mul (f64x2.sub (local.get $vTunThresh) (f64x2.sqrt (local.get $vRSq))) (f64x2.splat (f64.const 36))) (local.get $vEnv))
                          )
                          (local.set $vNatCarve
                            (v128.bitselect
                              (local.get $vTunCarve)
                              (local.get $vNatCarve)
                              (v128.and (local.get $vMask) (f64x2.gt (local.get $vTunCarve) (local.get $vNatCarve)))
                            )
                          )
                        )
                      )
                    )
                  )

                  (local.set $vMask (f64x2.gt (local.get $vNatCarve) (local.get $vZero)))
                  (if (i64x2.bitmask (local.get $vMask))
                    (then
                      (local.set $vMod (call $evalNoise3Pair (i32.const 288) (i32.const 336) (local.get $modSeed) (f64x2.mul (local.get $vH) (f64x2.splat (f64.const 0.0625)))))
                      (local.set $vNatCarve
                        (v128.bitselect
                          (f64x2.max (local.get $vZero) (f64x2.add (local.get $vNatCarve) (f64x2.mul (f64x2.mul (local.get $vMod) (f64x2.splat (f64.const 0.9))) (local.get $vEnv))))
                          (local.get $vZero)
                          (local.get $vMask)
                        )
                      )
                    )
                  )

                  (local.set $vComb
                    (v128.bitselect (f64x2.min (local.get $vBaseD) (f64x2.neg (local.get $vNatCarve))) (local.get $vBaseD) (f64x2.gt (local.get $vNatCarve) (local.get $vZero)))
                  )
                  (v128.store (local.get $addr) (f64x2.max (local.get $vNeg2) (f64x2.min (local.get $vPos2) (local.get $vComb))))
                )
                (else
                  (call $storeScalarDensity (f64x2.extract_lane 0 (local.get $vH)) (local.get $surfaceH) (local.get $foundationH) (local.get $addr))
                  (call $storeScalarDensity (f64x2.extract_lane 1 (local.get $vH)) (local.get $surfaceH) (local.get $foundationH) (i32.add (local.get $addr) (i32.const 8)))
                )
              )
            )
          )
          (local.set $vH (f64x2.add (local.get $vH) (local.get $vStep2)))
          (local.set $lh (i32.add (local.get $lh) (i32.const 2)))
          (br $pairLoop)
        )
      )
    )

    (if (i32.lt_s (local.get $lh) (local.get $count))
      (then
        (call $storeScalarDensity
          (f64.add (local.get $hStart) (f64.convert_i32_s (local.get $lh)))
          (local.get $surfaceH)
          (local.get $foundationH)
          (i32.add (local.get $outPtr) (i32.shl (local.get $lh) (i32.const 3)))
        )
      )
    )
  )
)

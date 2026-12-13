;; Hand-written WAT kernel for synchronous 3D cave SDF & chunk column evaluation
;; (issue #1387). Strictly <= 4,096 bytes with zero external imports so
;; `new WebAssembly.Module` compiles synchronously on browser main threads,
;; Web Workers, and Node.
;;
;; Linear memory layout:
;;   0..23   : evalCaveSample outputs when carveM > 0:
;;               0  (i32) outKind (0=none,1=tunnel,2=cavern,3=sinkhole,4=undercroft,5=starwell)
;;               4  (i32) outTheme (0=root-hall,1=ember-tube,2=ice-hollow,3=sea-cave,4=slot-cave,5=undercroft)
;;               8  (i32) outFlooded (0|1)
;;               16 (f64) outSkylight
;;   32..79  : Column scalars:
;;               32 (f64) waterLevelM
;;               40 (f64) halfWidthM
;;               48 (f64) u
;;               56 (f64) absU
;;               64 (f64) distS
;;               72 (f64) distU
;;   80..159 : Cavern grid + Z-plane cache (struct at 128: valid i32, iz f64, y0v f64, y1v f64)
;;   160..271: Tunnel grid + Z-plane caches (A at 208, B at 240)
;;   288..367: Mod grid + Z-plane cache (struct at 336)
;;   368..423: Entrance hit (368 hasEnt, 372 isStarwell, 376 entTheme, 384 radius, 392 topHM, 400 bottomHM, 408 depthM, 416 distHoriz)
;;   432..463: Province profile (432 hasProvince, 436 colTheme, 440 tunnelGain, 448 cavernGain, 456 vertStretch)
;;   4096+   : f64 density output buffer for `evalCaveColumnDensities`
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
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $edge0)) (f64.sub (local.get $edge1) (local.get $edge0)))
        (f64.const 0)
        (f64.const 1)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))
    )
  )

  (func $fade5 (param $t f64) (result f64)
    (f64.mul
      (f64.mul (f64.mul (local.get $t) (local.get $t)) (local.get $t))
      (f64.add
        (f64.mul
          (local.get $t)
          (f64.sub (f64.mul (local.get $t) (f64.const 6)) (f64.const 15))
        )
        (f64.const 10)
      )
    )
  )

  (func $avalancheSigned (param $h i32) (result f64)
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15)))
        (i32.const 0x85ebca77)
      )
    )
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const 0xc2b2ae3d)
      )
    )
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
    (f64.sub
      (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 4.6566128741615948e-10)) ;; 2 / 4294967295
      (f64.const 1)
    )
  )

  ;; Smooth periodic 3D value noise with per-column 1-slot iz-plane cache (y0v, y1v).
  (func $evalNoise3Cached
    (param $cachePtr i32)
    (param $seed i32)
    (param $ix0 f64)
    (param $fx f64)
    (param $iy0 f64)
    (param $fy f64)
    (param $hz f64)
    (param $periodX f64)
    (result f64)

    (local $iz0f f64)
    (local $fz f64)
    (local $y0v f64)
    (local $y1v f64)
    (local $k0 i64)
    (local $k1 i64)
    (local $ix1f f64)
    (local $ix0Hi i32)
    (local $ix1Hi i32)
    (local $s0 i32)
    (local $s1 i32)
    (local $x0 i32)
    (local $x1 i32)
    (local $iy0i i32)
    (local $iz0i i32)
    (local $y0 i32)
    (local $y1 i32)
    (local $z0 i32)
    (local $z1 i32)
    (local $a00 i32)
    (local $a10 i32)
    (local $a01 i32)
    (local $a11 i32)
    (local $ux f64)
    (local $uy f64)
    (local $uz f64)
    (local $c000 f64)
    (local $c010 f64)
    (local $c001 f64)
    (local $c011 f64)
    (local $x00 f64)
    (local $x10 f64)
    (local $x01 f64)
    (local $x11 f64)

    (local.set $iz0f (f64.floor (local.get $hz)))
    (local.set $fz (f64.sub (local.get $hz) (local.get $iz0f)))

    (if
      (i32.and
        (i32.ne (i32.load (local.get $cachePtr)) (i32.const 0))
        (f64.eq (local.get $iz0f) (f64.load (i32.add (local.get $cachePtr) (i32.const 8))))
      )
      (then
        (local.set $y0v (f64.load (i32.add (local.get $cachePtr) (i32.const 16))))
        (local.set $y1v (f64.load (i32.add (local.get $cachePtr) (i32.const 24))))
      )
      (else
        (local.set $ix1f
          (if (result f64) (f64.ge (f64.add (local.get $ix0) (f64.const 1)) (local.get $periodX))
            (then (f64.const 0))
            (else (f64.add (local.get $ix0) (f64.const 1)))
          )
        )
        (local.set $k0 (i64.trunc_f64_u (local.get $ix0)))
        (local.set $k1 (i64.trunc_f64_u (local.get $ix1f)))
        (local.set $ix0Hi (i32.wrap_i64 (i64.shr_u (local.get $k0) (i64.const 32))))
        (local.set $ix1Hi (i32.wrap_i64 (i64.shr_u (local.get $k1) (i64.const 32))))
        (local.set $s0
          (if (result i32) (i32.eqz (local.get $ix0Hi))
            (then (local.get $seed))
            (else (i32.xor (local.get $seed) (i32.mul (local.get $ix0Hi) (i32.const 0x9e3779b1))))
          )
        )
        (local.set $s1
          (if (result i32) (i32.eqz (local.get $ix1Hi))
            (then (local.get $seed))
            (else (i32.xor (local.get $seed) (i32.mul (local.get $ix1Hi) (i32.const 0x9e3779b1))))
          )
        )

        (local.set $x0 (i32.mul (i32.wrap_i64 (local.get $k0)) (i32.const 0x85ebca77))) ;; P2
        (local.set $x1 (i32.mul (i32.wrap_i64 (local.get $k1)) (i32.const 0x85ebca77)))
        (local.set $iy0i (i32.trunc_f64_s (local.get $iy0)))
        (local.set $iz0i (i32.trunc_f64_s (local.get $iz0f)))
        (local.set $y0 (i32.mul (local.get $iy0i) (i32.const 0xc2b2ae3d))) ;; P3
        (local.set $y1 (i32.mul (i32.add (local.get $iy0i) (i32.const 1)) (i32.const 0xc2b2ae3d)))
        (local.set $z0 (i32.mul (local.get $iz0i) (i32.const 0x27d4eb2f))) ;; P4
        (local.set $z1 (i32.mul (i32.add (local.get $iz0i) (i32.const 1)) (i32.const 0x27d4eb2f)))

        (local.set $a00 (i32.add (i32.add (local.get $s0) (local.get $x0)) (local.get $y0)))
        (local.set $a10 (i32.add (i32.add (local.get $s1) (local.get $x1)) (local.get $y0)))
        (local.set $a01 (i32.add (i32.add (local.get $s0) (local.get $x0)) (local.get $y1)))
        (local.set $a11 (i32.add (i32.add (local.get $s1) (local.get $x1)) (local.get $y1)))

        (local.set $ux (call $fade5 (local.get $fx)))
        (local.set $uy (call $fade5 (local.get $fy)))

        (local.set $c000 (call $avalancheSigned (i32.add (local.get $a00) (local.get $z0))))
        (local.set $x00
          (f64.add
            (local.get $c000)
            (f64.mul (local.get $ux) (f64.sub (call $avalancheSigned (i32.add (local.get $a10) (local.get $z0))) (local.get $c000)))
          )
        )
        (local.set $c010 (call $avalancheSigned (i32.add (local.get $a01) (local.get $z0))))
        (local.set $x10
          (f64.add
            (local.get $c010)
            (f64.mul (local.get $ux) (f64.sub (call $avalancheSigned (i32.add (local.get $a11) (local.get $z0))) (local.get $c010)))
          )
        )
        (local.set $c001 (call $avalancheSigned (i32.add (local.get $a00) (local.get $z1))))
        (local.set $x01
          (f64.add
            (local.get $c001)
            (f64.mul (local.get $ux) (f64.sub (call $avalancheSigned (i32.add (local.get $a10) (local.get $z1))) (local.get $c001)))
          )
        )
        (local.set $c011 (call $avalancheSigned (i32.add (local.get $a01) (local.get $z1))))
        (local.set $x11
          (f64.add
            (local.get $c011)
            (f64.mul (local.get $ux) (f64.sub (call $avalancheSigned (i32.add (local.get $a11) (local.get $z1))) (local.get $c011)))
          )
        )

        (local.set $y0v
          (f64.add (local.get $x00) (f64.mul (local.get $uy) (f64.sub (local.get $x10) (local.get $x00))))
        )
        (local.set $y1v
          (f64.add (local.get $x01) (f64.mul (local.get $uy) (f64.sub (local.get $x11) (local.get $x01))))
        )

        (i32.store (local.get $cachePtr) (i32.const 1))
        (f64.store (i32.add (local.get $cachePtr) (i32.const 8)) (local.get $iz0f))
        (f64.store (i32.add (local.get $cachePtr) (i32.const 16)) (local.get $y0v))
        (f64.store (i32.add (local.get $cachePtr) (i32.const 24)) (local.get $y1v))
      )
    )

    (local.set $uz (call $fade5 (local.get $fz)))
    (f64.add (local.get $y0v) (f64.mul (local.get $uz) (f64.sub (local.get $y1v) (local.get $y0v))))
  )

  ;; Evaluates cave SDF at (h, surfaceH, foundationH) for current column header in memory.
  ;; Returns:
  ;;   -1.0 if natural envelope > 0 requires JS `ensureColumnProvince` lazy evaluation first,
  ;;   0.0 if solid rock, or positive `carveM` (> 0, with metadata written to bytes 0..23).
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

    (local.set $floorH (f64.add (local.get $foundationH) (f64.const 0.5))) ;; FOUNDATION_SHELL_MARGIN_M
    (local.set $floorDist (f64.sub (local.get $h) (local.get $floorH)))
    (if (f64.le (local.get $floorDist) (f64.const 0))
      (then (return (f64.const 0)))
    )

    (local.set $bestCarve (f64.const 0))
    (local.set $bestKind (i32.const 0))
    (local.set $bestTheme (i32.const 0))
    (local.set $skylight (f64.const 0))

    ;; 1. Parent-owned sinkhole / mouth / starwell shaft.
    (if (i32.ne (i32.load (i32.const 368)) (i32.const 0))
      (then
        (if
          (i32.and
            (f64.le (local.get $h) (f64.load (i32.const 392))) ;; topHM
            (f64.ge (local.get $h) (f64.load (i32.const 400))) ;; bottomHM
          )
          (then
            (local.set $isStarwell (i32.load (i32.const 372)))
            (local.set $effR (f64.load (i32.const 384))) ;; radiusM
            (if (i32.eqz (local.get $isStarwell))
              (then
                (local.set $mod
                  (call $evalNoise3Cached
                    (i32.const 336)
                    (i32.load (i32.const 328))
                    (f64.load (i32.const 288))
                    (f64.load (i32.const 296))
                    (f64.load (i32.const 304))
                    (f64.load (i32.const 312))
                    (f64.mul (local.get $h) (f64.const 0.0625)) ;; h * (1/16)
                    (f64.load (i32.const 320))
                  )
                )
                (local.set $effR
                  (f64.mul (local.get $effR) (f64.add (f64.const 0.88) (f64.mul (f64.const 0.12) (local.get $mod))))
                )
              )
            )
            (local.set $shaftCarve
              (f64.min
                (f64.sub (local.get $effR) (f64.load (i32.const 416))) ;; distHoriz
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
                (local.set $bestKind
                  (if (result i32) (i32.ne (local.get $isStarwell) (i32.const 0))
                    (then (i32.const 5)) ;; starwell
                    (else (i32.const 3)) ;; sinkhole
                  )
                )
                (local.set $bestTheme (i32.load (i32.const 376)))
                (local.set $hFrac
                  (call $clamp
                    (f64.sub
                      (f64.const 1)
                      (f64.div
                        (f64.sub (f64.load (i32.const 392)) (local.get $h))
                        (f64.max (f64.const 12) (f64.mul (f64.load (i32.const 408)) (f64.const 1.25)))
                      )
                    )
                    (f64.const 0.25)
                    (f64.const 1)
                  )
                )
                (local.set $rFrac
                  (call $clamp
                    (f64.sub
                      (f64.const 1)
                      (f64.mul
                        (f64.const 0.5)
                        (f64.div (f64.load (i32.const 416)) (f64.max (f64.const 1) (local.get $effR)))
                      )
                    )
                    (f64.const 0)
                    (f64.const 1)
                  )
                )
                (local.set $skylight (call $clamp (f64.mul (local.get $hFrac) (local.get $rFrac)) (f64.const 0.15) (f64.const 1)))
              )
            )
          )
        )
      )
    )

    ;; 2. Above surfaceH - 8 m outside entrances is guaranteed solid surface skin.
    (local.set $surfDist (f64.sub (local.get $surfaceH) (local.get $h)))
    (block $done
      (br_if $done (f64.le (local.get $surfDist) (f64.const 8))) ;; SURFACE_TAPER_OUTER_M

      (local.set $cover (f64.sub (local.get $surfaceH) (local.get $floorH)))

      ;; 3. Orthogonal builders' undercroft.
      (local.set $distS (f64.load (i32.const 64)))
      (local.set $distU (f64.load (i32.const 72)))
      (if
        (i32.and
          (i32.and
            (f64.ge (local.get $cover) (f64.const 13)) ;; UNDERCROFT_MIN_COVER_M
            (f64.lt (local.get $floorDist) (f64.const 6)) ;; UNDERCROFT_JUNCTION_H
          )
          (i32.and
            (f64.le (f64.load (i32.const 56)) (f64.mul (f64.load (i32.const 40)) (f64.const 0.9)))
            (i32.or (f64.lt (local.get $distS) (f64.const 5)) (f64.lt (local.get $distU) (f64.const 5)))
          )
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
          (if (f64.lt (local.get $floorDist) (f64.const 5)) ;; UNDERCROFT_HEIGHT_M
            (then
              (local.set $clearV (f64.min (local.get $floorDist) (f64.sub (f64.const 5) (local.get $floorDist))))
              (if (f64.lt (local.get $distS) (f64.const 3))
                (then
                  (local.set $cSide (f64.min (f64.sub (f64.const 3) (local.get $distS)) (local.get $clearV)))
                  (if (f64.gt (local.get $cSide) (local.get $underCarve))
                    (then (local.set $underCarve (local.get $cSide)))
                  )
                )
              )
              (if (f64.lt (local.get $distU) (f64.const 3))
                (then
                  (local.set $cSide (f64.min (f64.sub (f64.const 3) (local.get $distU)) (local.get $clearV)))
                  (if (f64.gt (local.get $cSide) (local.get $underCarve))
                    (then (local.set $underCarve (local.get $cSide)))
                  )
                )
              )
            )
          )
          (if (f64.gt (local.get $underCarve) (local.get $bestCarve))
            (then
              (local.set $bestCarve (local.get $underCarve))
              (local.set $bestKind (i32.const 4)) ;; undercroft
              (local.set $bestTheme (i32.const 5)) ;; undercroft
            )
          )
        )
      )

      ;; 4. Natural caverns & winding tunnels.
      (local.set $botEnv
        (if (result f64) (f64.ge (local.get $floorDist) (f64.const 6))
          (then (f64.const 1))
          (else (call $smoothstep (f64.const 0) (f64.const 6) (local.get $floorDist)))
        )
      )
      (local.set $topEnv
        (if (result f64) (f64.ge (local.get $surfDist) (f64.const 14))
          (then (f64.const 1))
          (else (call $smoothstep (f64.const 8) (f64.const 14) (local.get $surfDist)))
        )
      )
      (local.set $envelope (f64.min (local.get $botEnv) (local.get $topEnv)))
      (br_if $done (f64.le (local.get $envelope) (f64.const 0)))

      (if (i32.eqz (i32.load (i32.const 432)))
        (then (return (f64.const -1)))
      )

      (local.set $tunGain (f64.load (i32.const 440)))
      (local.set $cavGain (f64.load (i32.const 448)))
      (local.set $vStretch (f64.load (i32.const 456)))
      (local.set $colTheme (i32.load (i32.const 436)))
      (local.set $naturalCarve (f64.const 0))
      (local.set $naturalKind (i32.const 0))

      ;; 4a. Deep caverns (cover >= 40 m).
      (if (f64.ge (local.get $cover) (f64.const 40))
        (then
          (local.set $cavVal
            (call $evalNoise3Cached
              (i32.const 128)
              (i32.load (i32.const 120))
              (f64.load (i32.const 80))
              (f64.load (i32.const 88))
              (f64.load (i32.const 96))
              (f64.load (i32.const 104))
              (f64.div (local.get $h) (f64.mul (f64.const 80) (f64.max (f64.const 0.7) (local.get $vStretch))))
              (f64.load (i32.const 112))
            )
          )
          (local.set $cavThresh
            (f64.sub (f64.const 0.36) (f64.mul (f64.const 0.08) (f64.sub (local.get $cavGain) (f64.const 1))))
          )
          (if (f64.gt (local.get $cavVal) (local.get $cavThresh))
            (then
              (local.set $naturalCarve
                (f64.mul
                  (f64.mul
                    (f64.mul (f64.sub (local.get $cavVal) (local.get $cavThresh)) (f64.const 72))
                    (local.get $envelope)
                  )
                  (local.get $cavGain)
                )
              )
              (local.set $naturalKind (i32.const 2)) ;; cavern
            )
          )
        )
      )

      ;; 4b. Winding tunnels (early-skip on |n1|).
      (local.set $tunHz (f64.div (local.get $h) (f64.mul (f64.const 28) (local.get $vStretch))))
      (local.set $tunThresh (call $clamp (f64.mul (f64.const 0.19) (local.get $tunGain)) (f64.const 0.06) (f64.const 0.28)))
      (local.set $n1
        (call $evalNoise3Cached
          (i32.const 208)
          (i32.load (i32.const 200))
          (f64.load (i32.const 160))
          (f64.load (i32.const 168))
          (f64.load (i32.const 176))
          (f64.load (i32.const 184))
          (local.get $tunHz)
          (f64.load (i32.const 192))
        )
      )
      (if (f64.lt (f64.abs (local.get $n1)) (local.get $tunThresh))
        (then
          (local.set $n2
            (call $evalNoise3Cached
              (i32.const 240)
              (i32.load (i32.const 204))
              (f64.load (i32.const 160))
              (f64.load (i32.const 168))
              (f64.load (i32.const 176))
              (f64.load (i32.const 184))
              (local.get $tunHz)
              (f64.load (i32.const 192))
            )
          )
          (local.set $rSq (f64.add (f64.mul (local.get $n1) (local.get $n1)) (f64.mul (local.get $n2) (local.get $n2))))
          (if (f64.lt (local.get $rSq) (f64.mul (local.get $tunThresh) (local.get $tunThresh)))
            (then
              (local.set $tunCarve
                (f64.mul
                  (f64.mul (f64.sub (local.get $tunThresh) (f64.sqrt (local.get $rSq))) (f64.const 36))
                  (local.get $envelope)
                )
              )
              (if (f64.gt (local.get $tunCarve) (local.get $naturalCarve))
                (then
                  (local.set $naturalCarve (local.get $tunCarve))
                  (local.set $naturalKind (i32.const 1)) ;; tunnel
                )
              )
            )
          )
        )
      )

      ;; Fine wall roughness inside already-open natural caves.
      (if (f64.gt (local.get $naturalCarve) (f64.const 0))
        (then
          (local.set $mod
            (call $evalNoise3Cached
              (i32.const 336)
              (i32.load (i32.const 328))
              (f64.load (i32.const 288))
              (f64.load (i32.const 296))
              (f64.load (i32.const 304))
              (f64.load (i32.const 312))
              (f64.mul (local.get $h) (f64.const 0.0625))
              (f64.load (i32.const 320))
            )
          )
          (local.set $naturalCarve
            (f64.max
              (f64.const 0)
              (f64.add (local.get $naturalCarve) (f64.mul (f64.mul (local.get $mod) (f64.const 0.9)) (local.get $envelope)))
            )
          )
          (if (f64.gt (local.get $naturalCarve) (local.get $bestCarve))
            (then
              (local.set $bestCarve (local.get $naturalCarve))
              (local.set $bestKind (local.get $naturalKind))
              (local.set $bestTheme
                (if (result i32)
                  (i32.and
                    (f64.lt (local.get $floorDist) (f64.const 12))
                    (i32.and (f64.ge (local.get $cover) (f64.const 90)) (i32.ne (local.get $colTheme) (i32.const 5)))
                  )
                  (then (i32.const 1)) ;; ember-tube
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

  ;; Batch vertical column density evaluator (0-ULP identical to caveSampleInto + applyCavesToDensity).
  (func (export "evalCaveColumnDensities")
    (param $hStart f64)
    (param $count i32)
    (param $surfaceH f64)
    (param $foundationH f64)
    (param $outPtr i32)
    (local $lh i32)
    (local $h f64)
    (local $carveM f64)
    (local $baseD f64)
    (local $comb f64)

    (local.set $lh (i32.const 0))
    (loop $hLoop
      (if (i32.lt_s (local.get $lh) (local.get $count))
        (then
          (local.set $h (f64.add (local.get $hStart) (f64.convert_i32_s (local.get $lh))))
          (local.set $carveM (call $evalCaveSample (local.get $h) (local.get $surfaceH) (local.get $foundationH)))
          (local.set $baseD (f64.sub (local.get $surfaceH) (local.get $h)))
          (local.set $comb
            (if (result f64) (f64.gt (local.get $carveM) (f64.const 0))
              (then (f64.min (local.get $baseD) (f64.neg (local.get $carveM))))
              (else (local.get $baseD))
            )
          )
          (f64.store
            (i32.add (local.get $outPtr) (i32.shl (local.get $lh) (i32.const 3)))
            (call $clamp (local.get $comb) (f64.const -2) (f64.const 2))
          )
          (local.set $lh (i32.add (local.get $lh) (i32.const 1)))
          (br $hLoop)
        )
      )
    )
  )
)

;; Deterministic zero-import WebAssembly water physics kernel for @arcward/sim (`packages/sim/src/water`).
;; Strictly <= 4,096 B, 1-page (65,536 B) linear memory, non-trapping trunc_sat/bounds checks.
;;
;; Linear memory layout:
;;   0..135   (f64[0..16]): origin(ts0,s,u,h), local(s,u,h), vel(s,u,h), rem(s,u,h), hitN(s,u,h), feetDepthM
;;   256..271 (i32[64..67]): mode, grounded, onSteepSlope, rebaseCount
;;   512..4607   (f64[512]): batch depthM
;;   4608..8703  (f64[512]): batch moveS
;;   8704..12799 (f64[512]): batch moveU
;;   12800..16895 (f64[512]): batch flowS
;;   16896..20991 (f64[512]): batch flowU
;;   20992..25087 (f64[512]): batch outMoveS
;;   25088..29183 (f64[512]): batch outMoveU
;;   29184..33279 (f64[512]): batch outFactor
;;   33280..33791 (u8[512]):  batch outMode (0=walk, 1=wade, 2=swim)

(module
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  (func $floorMod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (local.get $m) (f64.floor (f64.div (local.get $x) (local.get $m))))
      )
    )
    (if (i32.or (f64.ge (local.get $r) (local.get $m)) (f64.lt (local.get $r) (f64.const 0.0)))
      (then (return (f64.const 0.0)))
    )
    (local.get $r)
  )

  ;; Fast <= 2-ULP e^(-x) for x >= 0 via Cody-Waite mod ln(2) + degree-9 Horner + 2^k scale.
  (func $expNeg (export "expNeg") (param $x f64) (result f64)
    (local $negX f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $p f64)
    (local $scale f64)
    (if (i32.eqz (call $isFinite (local.get $x)))
      (then (return (f64.const 0.0)))
    )
    (if (f64.le (local.get $x) (f64.const 0.0))
      (then (return (f64.const 1.0)))
    )
    (if (f64.ge (local.get $x) (f64.const 708.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $negX (f64.neg (local.get $x)))
    (local.set $kf (f64.nearest (f64.mul (local.get $negX) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_sat_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $negX) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082149292705877e-10))
      )
    )
    (local.set $p (f64.const 2.505210838544172e-8))
    (local.set $p (f64.add (f64.const 2.755731922398589e-7) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 2.755731922398589e-6) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 1.984126984126984e-4) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 1.388888888888889e-3) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 8.333333333333333e-3) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 4.1666666666666664e-2) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 1.6666666666666666e-1) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 0.5) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $p) (local.get $r))))
    (local.set $p (f64.add (f64.const 1.0) (f64.mul (local.get $p) (local.get $r))))
    (local.set $scale
      (f64.reinterpret_i64
        (i64.shl (i64.extend_i32_s (i32.add (i32.const 1023) (local.get $k))) (i64.const 52))
      )
    )
    (f64.mul (local.get $p) (local.get $scale))
  )

  ;; Wraps origin(ts0,s) by carrying whole 64m tiles and wrapping ts0 modulo tilesAround.
  (func $rebaseAndWrap (param $tilesAround f64)
    (local $origS f64)
    (local $carry f64)
    (local $s f64)
    (local $ts0 f64)
    ;; origin.s += localS; origin.u += localU; origin.h += localH
    (local.set $origS (f64.add (f64.load (i32.const 8)) (f64.load (i32.const 32))))
    (v128.store (i32.const 16) (f64x2.add (v128.load (i32.const 16)) (v128.load align=8 (i32.const 40))))
    (f64.store (i32.const 32) (f64.const 0.0))
    (v128.store align=8 (i32.const 40) (f64x2.splat (f64.const 0.0)))

    (local.set $carry (f64.floor (f64.div (local.get $origS) (f64.const 64.0))))
    (local.set $s (f64.sub (local.get $origS) (f64.mul (local.get $carry) (f64.const 64.0))))
    (local.set $ts0
      (call $floorMod
        (f64.add (f64.load (i32.const 0)) (local.get $carry))
        (local.get $tilesAround)
      )
    )
    (if (i32.or (f64.ge (local.get $s) (f64.const 64.0)) (f64.lt (local.get $s) (f64.const 0.0)))
      (then
        (local.set $s (f64.const 0.0))
        (if (f64.lt (local.get $origS) (f64.const 0.0))
          (then
            (local.set $ts0
              (call $floorMod (f64.add (local.get $ts0) (f64.const 1.0)) (local.get $tilesAround))
            )
          )
        )
      )
    )
    (f64.store (i32.const 0) (local.get $ts0))
    (f64.store (i32.const 8) (local.get $s))
    (i32.store (i32.const 268) (i32.add (i32.load (i32.const 268)) (i32.const 1)))
  )

  ;; Evaluates per-tick swim velocity & drag; writes velS/velU/velH (56/64/72) and remS/remU/remH (80/88/96).
  ;; actionFlag: 0=neutral, 1=rise (jump only), 2=dive (crouch only).
  (func (export "beginSwimStep")
    (param $surfaceM f64)
    (param $flowS f64)
    (param $flowU f64)
    (param $moveS f64)
    (param $moveU f64)
    (param $swimScale f64)
    (param $actionFlag i32)
    (param $dtS f64)
    (local $velS f64)
    (local $velU f64)
    (local $velH f64)
    (local $footH f64)
    (local $target f64)
    (local $drag f64)

    (i32.store (i32.const 260) (i32.const 0))
    (i32.store (i32.const 264) (i32.const 0))

    (local.set $velS (f64.add (f64.mul (local.get $moveS) (local.get $swimScale)) (local.get $flowS)))
    (local.set $velU (f64.add (f64.mul (local.get $moveU) (local.get $swimScale)) (local.get $flowU)))
    (local.set $velH (f64.load (i32.const 72)))
    (if (i32.eqz (call $isFinite (local.get $velH)))
      (then (local.set $velH (f64.const 0.0)))
    )

    (local.set $footH (f64.add (f64.load (i32.const 24)) (f64.load (i32.const 48))))
    ;; buoyant = clamp(2.0 * ((surfaceM - 1.35) - footH), -1.2, 1.2)
    (local.set $target
      (f64.max
        (f64.const -1.2)
        (f64.min
          (f64.const 1.2)
          (f64.mul
            (f64.const 2.0)
            (f64.sub (f64.sub (local.get $surfaceM) (f64.const 1.35)) (local.get $footH))
          )
        )
      )
    )
    (if (i32.eq (local.get $actionFlag) (i32.const 2))
      (then (local.set $target (f64.const -1.2)))
      (else
        (if
          (i32.and
            (i32.eq (local.get $actionFlag) (i32.const 1))
            (f64.lt (local.get $footH) (f64.sub (local.get $surfaceM) (f64.const 1.1)))
          )
          (then (local.set $target (f64.const 1.2)))
        )
      )
    )

    (local.set $drag (f64.sub (f64.const 1.0) (call $expNeg (f64.mul (f64.const 8.0) (local.get $dtS)))))
    (local.set $velH
      (f64.add (local.get $velH) (f64.mul (f64.sub (local.get $target) (local.get $velH)) (local.get $drag)))
    )

    (f64.store (i32.const 56) (local.get $velS))
    (f64.store (i32.const 64) (local.get $velU))
    (f64.store (i32.const 72) (local.get $velH))
    (f64.store (i32.const 80) (f64.mul (local.get $velS) (local.get $dtS)))
    (f64.store (i32.const 88) (f64.mul (local.get $velU) (local.get $dtS)))
    (f64.store (i32.const 96) (f64.mul (local.get $velH) (local.get $dtS)))
  )

  ;; Resolves a single sweep-and-slide collision hit in swim state. Returns 1 if valid normal applied, 0 to stop loop.
  (func (export "resolveSwimHit")
    (param $hitS f64)
    (param $hitU f64)
    (param $hitH f64)
    (param $rawNs f64)
    (param $rawNu f64)
    (param $rawNh f64)
    (param $hasNormal i32)
    (result i32)
    (local $remS f64)
    (local $remU f64)
    (local $remH f64)
    (local $nLen f64)
    (local $ns f64)
    (local $nu f64)
    (local $nh f64)
    (local $velS f64)
    (local $velU f64)
    (local $velH f64)
    (local $into f64)
    (local $maxAbs f64)
    (local $sx f64)
    (local $sy f64)
    (local $sz f64)

    (local.set $remS (f64.sub (f64.load (i32.const 80)) (f64.sub (local.get $hitS) (f64.load (i32.const 32)))))
    (local.set $remU (f64.sub (f64.load (i32.const 88)) (f64.sub (local.get $hitU) (f64.load (i32.const 40)))))
    (local.set $remH (f64.sub (f64.load (i32.const 96)) (f64.sub (local.get $hitH) (f64.load (i32.const 48)))))

    (f64.store (i32.const 32) (local.get $hitS))
    (f64.store (i32.const 40) (local.get $hitU))
    (f64.store (i32.const 48) (local.get $hitH))

    (if (i32.eqz (local.get $hasNormal))
      (then
        (f64.store (i32.const 80) (local.get $remS))
        (f64.store (i32.const 88) (local.get $remU))
        (f64.store (i32.const 96) (local.get $remH))
        (return (i32.const 0))
      )
    )

    ;; overflow-safe norm check matching Math.hypot
    (local.set $maxAbs
      (f64.max
        (f64.max (f64.abs (local.get $rawNs)) (f64.abs (local.get $rawNu)))
        (f64.abs (local.get $rawNh))
      )
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $maxAbs))) (f64.le (local.get $maxAbs) (f64.const 0.0)))
      (then
        (f64.store (i32.const 80) (local.get $remS))
        (f64.store (i32.const 88) (local.get $remU))
        (f64.store (i32.const 96) (local.get $remH))
        (return (i32.const 0))
      )
    )
    (local.set $sx (f64.div (local.get $rawNs) (local.get $maxAbs)))
    (local.set $sy (f64.div (local.get $rawNu) (local.get $maxAbs)))
    (local.set $sz (f64.div (local.get $rawNh) (local.get $maxAbs)))
    (local.set $nLen
      (f64.mul
        (local.get $maxAbs)
        (f64.sqrt
          (f64.add
            (f64.add (f64.mul (local.get $sx) (local.get $sx)) (f64.mul (local.get $sy) (local.get $sy)))
            (f64.mul (local.get $sz) (local.get $sz))
          )
        )
      )
    )
    (if (i32.or (i32.eqz (call $isFinite (local.get $nLen))) (f64.lt (local.get $nLen) (f64.const 1e-9)))
      (then
        (f64.store (i32.const 80) (local.get $remS))
        (f64.store (i32.const 88) (local.get $remU))
        (f64.store (i32.const 96) (local.get $remH))
        (return (i32.const 0))
      )
    )

    (local.set $ns (f64.div (local.get $rawNs) (local.get $nLen)))
    (local.set $nu (f64.div (local.get $rawNu) (local.get $nLen)))
    (local.set $nh (f64.div (local.get $rawNh) (local.get $nLen)))

    ;; push off SKIN_M = 1e-4
    (f64.store (i32.const 32) (f64.add (local.get $hitS) (f64.mul (local.get $ns) (f64.const 1e-4))))
    (f64.store (i32.const 40) (f64.add (local.get $hitU) (f64.mul (local.get $nu) (f64.const 1e-4))))
    (f64.store (i32.const 48) (f64.add (local.get $hitH) (f64.mul (local.get $nh) (f64.const 1e-4))))

    (local.set $into
      (f64.add
        (f64.add (f64.mul (local.get $remS) (local.get $ns)) (f64.mul (local.get $remU) (local.get $nu)))
        (f64.mul (local.get $remH) (local.get $nh))
      )
    )
    (if (f64.lt (local.get $into) (f64.const 0.0))
      (then
        (local.set $remS (f64.sub (local.get $remS) (f64.mul (local.get $into) (local.get $ns))))
        (local.set $remU (f64.sub (local.get $remU) (f64.mul (local.get $into) (local.get $nu))))
        (local.set $remH (f64.sub (local.get $remH) (f64.mul (local.get $into) (local.get $nh))))
      )
    )
    (f64.store (i32.const 80) (local.get $remS))
    (f64.store (i32.const 88) (local.get $remU))
    (f64.store (i32.const 96) (local.get $remH))

    (local.set $velS (f64.load (i32.const 56)))
    (local.set $velU (f64.load (i32.const 64)))
    (local.set $velH (f64.load (i32.const 72)))
    (local.set $into
      (f64.add
        (f64.add (f64.mul (local.get $velS) (local.get $ns)) (f64.mul (local.get $velU) (local.get $nu)))
        (f64.mul (local.get $velH) (local.get $nh))
      )
    )
    (if (f64.lt (local.get $into) (f64.const 0.0))
      (then
        (f64.store (i32.const 56) (f64.sub (local.get $velS) (f64.mul (local.get $into) (local.get $ns))))
        (f64.store (i32.const 64) (f64.sub (local.get $velU) (f64.mul (local.get $into) (local.get $nu))))
        (f64.store (i32.const 72) (f64.sub (local.get $velH) (f64.mul (local.get $into) (local.get $nh))))
      )
    )
    (i32.const 1)
  )

  ;; Multi-tick open-water swim integrator over a flat bed at $bedH (handles buoyancy, drag,
  ;; bed floor + SKIN_M clamp, seam-wrapping origin carry, and 1 km REBASE_DISTANCE_M rebases).
  (func (export "stepFlatSwimBatch")
    (param $ticks i32)
    (param $surfaceM f64)
    (param $bedH f64)
    (param $flowS f64)
    (param $flowU f64)
    (param $C f64)
    (param $moveS f64)
    (param $moveU f64)
    (param $swimScale f64)
    (param $actionFlag i32)
    (param $dtS f64)
    (result i32)
    (local $tilesAround f64)
    (local $drag f64)
    (local $velS f64)
    (local $velU f64)
    (local $velH f64)
    (local $locS f64)
    (local $locU f64)
    (local $locH f64)
    (local $origH f64)
    (local $footH f64)
    (local $target f64)
    (local $bedFloor f64)
    (local $nextFootH f64)
    (local $tick i32)

    (if (i32.le_s (local.get $ticks) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (if
      (i32.or
        (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0.0)))
        (i32.or (i32.eqz (call $isFinite (local.get $dtS))) (f64.le (local.get $dtS) (f64.const 0.0)))
      )
      (then (return (i32.const 0)))
    )
    (local.set $tilesAround (f64.div (local.get $C) (f64.const 64.0)))
    (if (i32.or (i32.eqz (call $isFinite (local.get $tilesAround))) (f64.ne (local.get $tilesAround) (f64.floor (local.get $tilesAround))))
      (then (return (i32.const 0)))
    )

    (local.set $drag (f64.sub (f64.const 1.0) (call $expNeg (f64.mul (f64.const 8.0) (local.get $dtS)))))
    (local.set $velS (f64.add (f64.mul (local.get $moveS) (local.get $swimScale)) (local.get $flowS)))
    (local.set $velU (f64.add (f64.mul (local.get $moveU) (local.get $swimScale)) (local.get $flowU)))
    (local.set $velH (f64.load (i32.const 72)))
    (if (i32.eqz (call $isFinite (local.get $velH)))
      (then (local.set $velH (f64.const 0.0)))
    )
    (local.set $locS (f64.load (i32.const 32)))
    (local.set $locU (f64.load (i32.const 40)))
    (local.set $locH (f64.load (i32.const 48)))
    (local.set $origH (f64.load (i32.const 24)))
    (local.set $bedFloor (f64.add (local.get $bedH) (f64.const 1e-4)))

    (i32.store (i32.const 260) (i32.const 0))
    (i32.store (i32.const 264) (i32.const 0))

    (local.set $tick (i32.const 0))
    (loop $L
      (local.set $footH (f64.add (local.get $origH) (local.get $locH)))
      (local.set $target
        (f64.max
          (f64.const -1.2)
          (f64.min
            (f64.const 1.2)
            (f64.mul
              (f64.const 2.0)
              (f64.sub (f64.sub (local.get $surfaceM) (f64.const 1.35)) (local.get $footH))
            )
          )
        )
      )
      (if (i32.eq (local.get $actionFlag) (i32.const 2))
        (then (local.set $target (f64.const -1.2)))
        (else
          (if
            (i32.and
              (i32.eq (local.get $actionFlag) (i32.const 1))
              (f64.lt (local.get $footH) (f64.sub (local.get $surfaceM) (f64.const 1.1)))
            )
            (then (local.set $target (f64.const 1.2)))
          )
        )
      )
      (local.set $velH
        (f64.add (local.get $velH) (f64.mul (f64.sub (local.get $target) (local.get $velH)) (local.get $drag)))
      )

      (local.set $locS (f64.add (local.get $locS) (f64.mul (local.get $velS) (local.get $dtS))))
      (local.set $locU (f64.add (local.get $locU) (f64.mul (local.get $velU) (local.get $dtS))))
      (local.set $locH (f64.add (local.get $locH) (f64.mul (local.get $velH) (local.get $dtS))))

      ;; Clamp against bed floor at local + 1e-4 SKIN_M (zeros downward velocity on bed hit)
      (local.set $nextFootH (f64.add (local.get $origH) (local.get $locH)))
      (if (f64.lt (local.get $nextFootH) (local.get $bedFloor))
        (then
          (local.set $locH (f64.sub (local.get $bedFloor) (local.get $origH)))
          (if (f64.lt (local.get $velH) (f64.const 0.0))
            (then (local.set $velH (f64.const 0.0)))
          )
        )
      )

      ;; Rebase when > REBASE_DISTANCE_M (1000m)
      (if
        (i32.or
          (i32.or
            (f64.gt (f64.abs (local.get $locS)) (f64.const 1000.0))
            (f64.gt (f64.abs (local.get $locU)) (f64.const 1000.0))
          )
          (f64.gt (f64.abs (local.get $locH)) (f64.const 1000.0))
        )
        (then
          (f64.store (i32.const 32) (local.get $locS))
          (f64.store (i32.const 40) (local.get $locU))
          (f64.store (i32.const 48) (local.get $locH))
          (call $rebaseAndWrap (local.get $tilesAround))
          (local.set $locS (f64.const 0.0))
          (local.set $locU (f64.const 0.0))
          (local.set $locH (f64.const 0.0))
          (local.set $origH (f64.load (i32.const 24)))
        )
      )

      (local.set $tick (i32.add (local.get $tick) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $tick) (local.get $ticks)))
    )

    (f64.store (i32.const 32) (local.get $locS))
    (f64.store (i32.const 40) (local.get $locU))
    (f64.store (i32.const 48) (local.get $locH))
    (f64.store (i32.const 56) (local.get $velS))
    (f64.store (i32.const 64) (local.get $velU))
    (f64.store (i32.const 72) (local.get $velH))
    (i32.const 1)
  )

  ;; Vectorized 2-wide f64x2 wade speed factor & current-mixing batch evaluator (up to 512 entries per call).
  (func (export "evalWaterWadeBatch") (param $count i32)
    (local $n i32)
    (local $i i32)
    (local $off i32)
    (local $d f64)
    (local $f f64)
    (local $k f64)
    (local $ms f64)
    (local $mu f64)
    (local $fs f64)
    (local $fu f64)
    (local $vd v128)
    (local $vf v128)
    (local $vk v128)
    (local $vms v128)
    (local $vmu v128)
    (local $vfs v128)
    (local $vfu v128)
    (local $dFin v128)
    (local $vZero v128)
    (local $vOne v128)
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (local.set $n (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512))))
    (local.set $vZero (f64x2.splat (f64.const 0.0)))
    (local.set $vOne (f64x2.splat (f64.const 1.0)))
    (local.set $i (i32.const 0))

    ;; 2-wide f64x2 SIMD main loop
    (block $done_simd
      (loop $simd
        (br_if $done_simd (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $n)))
        (local.set $off (i32.shl (local.get $i) (i32.const 3)))
        (local.set $vd (v128.load (i32.add (i32.const 512) (local.get $off))))
        (local.set $vms (v128.load (i32.add (i32.const 4608) (local.get $off))))
        (local.set $vmu (v128.load (i32.add (i32.const 8704) (local.get $off))))
        (local.set $vfs (v128.load (i32.add (i32.const 12800) (local.get $off))))
        (local.set $vfu (v128.load (i32.add (i32.const 16896) (local.get $off))))

        (local.set $vms (v128.bitselect (local.get $vms) (local.get $vZero) (f64x2.eq (f64x2.sub (local.get $vms) (local.get $vms)) (local.get $vZero))))
        (local.set $vmu (v128.bitselect (local.get $vmu) (local.get $vZero) (f64x2.eq (f64x2.sub (local.get $vmu) (local.get $vmu)) (local.get $vZero))))
        (local.set $vfs (v128.bitselect (local.get $vfs) (local.get $vZero) (f64x2.eq (f64x2.sub (local.get $vfs) (local.get $vfs)) (local.get $vZero))))
        (local.set $vfu (v128.bitselect (local.get $vfu) (local.get $vZero) (f64x2.eq (f64x2.sub (local.get $vfu) (local.get $vfu)) (local.get $vZero))))

        (local.set $dFin (f64x2.eq (f64x2.sub (local.get $vd) (local.get $vd)) (local.get $vZero)))
        (local.set $vf
          (v128.bitselect
            (f64x2.max
              (local.get $vZero)
              (f64x2.min
                (local.get $vOne)
                (f64x2.div
                  (f64x2.sub (local.get $vd) (f64x2.splat (f64.const 0.4)))
                  (f64x2.splat (f64.sub (f64.const 1.4) (f64.const 0.4))))))
            (local.get $vZero)
            (local.get $dFin)))
        (local.set $vk
          (v128.bitselect
            (f64x2.sub (local.get $vOne) (f64x2.mul (f64x2.splat (f64.sub (f64.const 1.0) (f64.const 0.4))) (local.get $vf)))
            (local.get $vOne)
            (local.get $dFin)))

        (v128.store (i32.add (i32.const 29184) (local.get $off)) (local.get $vk))
        (v128.store (i32.add (i32.const 20992) (local.get $off))
          (f64x2.add (f64x2.mul (local.get $vms) (local.get $vk)) (f64x2.mul (local.get $vfs) (local.get $vf))))
        (v128.store (i32.add (i32.const 25088) (local.get $off))
          (f64x2.add (f64x2.mul (local.get $vmu) (local.get $vk)) (f64x2.mul (local.get $vfu) (local.get $vf))))

        (local.set $d (f64x2.extract_lane 0 (local.get $vd)))
        (i32.store8 (i32.add (i32.const 33280) (local.get $i))
          (select
            (select (i32.const 2) (select (i32.const 0) (i32.const 1) (f64.lt (local.get $d) (f64.const 0.4))) (f64.gt (local.get $d) (f64.const 1.4)))
            (i32.const 0)
            (i64.ne (i64x2.extract_lane 0 (local.get $dFin)) (i64.const 0))))
        (local.set $d (f64x2.extract_lane 1 (local.get $vd)))
        (i32.store8 (i32.add (i32.const 33281) (local.get $i))
          (select
            (select (i32.const 2) (select (i32.const 0) (i32.const 1) (f64.lt (local.get $d) (f64.const 0.4))) (f64.gt (local.get $d) (f64.const 1.4)))
            (i32.const 0)
            (i64.ne (i64x2.extract_lane 1 (local.get $dFin)) (i64.const 0))))

        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $simd)
      )
    )

    ;; Scalar tail for odd count
    (block $done
      (loop $L
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
      (local.set $off (i32.shl (local.get $i) (i32.const 3)))
      (local.set $d (f64.load (i32.add (i32.const 512) (local.get $off))))
      (local.set $ms (f64.load (i32.add (i32.const 4608) (local.get $off))))
      (local.set $mu (f64.load (i32.add (i32.const 8704) (local.get $off))))
      (local.set $fs (f64.load (i32.add (i32.const 12800) (local.get $off))))
      (local.set $fu (f64.load (i32.add (i32.const 16896) (local.get $off))))

      (if (i32.eqz (call $isFinite (local.get $ms))) (then (local.set $ms (f64.const 0.0))))
      (if (i32.eqz (call $isFinite (local.get $mu))) (then (local.set $mu (f64.const 0.0))))
      (if (i32.eqz (call $isFinite (local.get $fs))) (then (local.set $fs (f64.const 0.0))))
      (if (i32.eqz (call $isFinite (local.get $fu))) (then (local.set $fu (f64.const 0.0))))

      (if (i32.eqz (call $isFinite (local.get $d)))
        (then
          (local.set $f (f64.const 0.0))
          (local.set $k (f64.const 1.0))
          (i32.store8 (i32.add (i32.const 33280) (local.get $i)) (i32.const 0))
        )
        (else
          (local.set $f
            (f64.max
              (f64.const 0.0)
              (f64.min
                (f64.const 1.0)
                (f64.div
                  (f64.sub (local.get $d) (f64.const 0.4))
                  (f64.sub (f64.const 1.4) (f64.const 0.4))
                )
              )
            )
          )
          (local.set $k
            (f64.sub (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (f64.const 0.4)) (local.get $f)))
          )
          (i32.store8
            (i32.add (i32.const 33280) (local.get $i))
            (select
              (i32.const 2)
              (select (i32.const 0) (i32.const 1) (f64.lt (local.get $d) (f64.const 0.4)))
              (f64.gt (local.get $d) (f64.const 1.4))
            )
          )
        )
      )

      (f64.store (i32.add (i32.const 29184) (local.get $off)) (local.get $k))
      (f64.store
        (i32.add (i32.const 20992) (local.get $off))
        (f64.add (f64.mul (local.get $ms) (local.get $k)) (f64.mul (local.get $fs) (local.get $f)))
      )
      (f64.store
        (i32.add (i32.const 25088) (local.get $off))
        (f64.add (f64.mul (local.get $mu) (local.get $k)) (f64.mul (local.get $fu) (local.get $f)))
      )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )
  )
)

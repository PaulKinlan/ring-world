;; Zero-import WebAssembly RK2 advection, visibility & acoustic spatial kernel
;; for packages/sim/src/artifacts (`advect.ts` + `RingArtifactLog`).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static dense SoA memory layout (ARTIFACT_KERNEL_MAX_BATCH = 256):
;;   0..2047      f64[256] ts0          (tile index along ring)
;;   2048..4095   f64[256] s            (local tile offset s, m)
;;   4096..6143   f64[256] u            (cross-ring offset u, m)
;;   6144..8191   f64[256] h            (elevation h, m)
;;   8192..10239  f64[256] auxA         (createdSimS in scans; traveledM in advect batch)
;;   10240..12287 f64[256] lastSimS     (last stepped simTimeS)
;;   12288..13311 i32[256] auxI         (kind 0=bottle/1=chime in scans; stallCount in advect)
;;   13312..14335 i32[256] state        (0=beached, 1=drifting in advect batch)
;;   14336..15359 i32[256] outIndex     (matching indices)
;;   15360..17407 f64[256] outDistM     (3D distance, m)
;;   17408..19455 f64[256] outPatina    (patina [0, 1])
;;   19456..21503 f64[256] outGain      (chime gain (0, 1])
;;   21504..23551 f64[256] outPan       (chime stereo pan [-1, 1])
;;   24576..24703 scalar RK2 step registers (ts0, s, u, h, traveled, lastSimS, midTs0/S/U, next...)

(module
  (memory (export "memory") 1 1)

  ;; Overflow-safe 2D Euclidean norm
  (func $hypot2 (param $a f64) (param $b f64) (result f64)
    (local $ax f64) (local $ay f64) (local $m f64) (local $sx f64) (local $sy f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (local.set $m (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.eq (local.get $m) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.ne (f64.sub (local.get $m) (local.get $m)) (f64.const 0.0))
      (then (return (local.get $m)))
    )
    (local.set $sx (f64.div (local.get $ax) (local.get $m)))
    (local.set $sy (f64.div (local.get $ay) (local.get $m)))
    (f64.mul (local.get $m) (f64.sqrt (f64.add (f64.mul (local.get $sx) (local.get $sx)) (f64.mul (local.get $sy) (local.get $sy)))))
  )

  ;; Overflow-safe 3D Euclidean norm
  (func $hypot3 (param $a f64) (param $b f64) (param $c f64) (result f64)
    (local $ax f64) (local $ay f64) (local $az f64) (local $m f64)
    (local $sx f64) (local $sy f64) (local $sz f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (local.set $az (f64.abs (local.get $c)))
    (local.set $m (f64.max (f64.max (local.get $ax) (local.get $ay)) (local.get $az)))
    (if (f64.eq (local.get $m) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.ne (f64.sub (local.get $m) (local.get $m)) (f64.const 0.0))
      (then (return (local.get $m)))
    )
    (local.set $sx (f64.div (local.get $ax) (local.get $m)))
    (local.set $sy (f64.div (local.get $ay) (local.get $m)))
    (local.set $sz (f64.div (local.get $az) (local.get $m)))
    (f64.mul
      (local.get $m)
      (f64.sqrt
        (f64.add
          (f64.add (f64.mul (local.get $sx) (local.get $sx)) (f64.mul (local.get $sy) (local.get $sy)))
          (f64.mul (local.get $sz) (local.get $sz))
        )
      )
    )
  )

  ;; Exact IEEE-754 truncated remainder x % y for finite y > 0 using Veltkamp split
  (func $fmod_pos (param $x f64) (param $y f64) (result f64)
    (local $ax f64) (local $r f64) (local $q f64) (local $t f64)
    (local $qh f64) (local $ql f64) (local $yh f64) (local $yl f64)
    (local $phi f64) (local $plo f64) (local $iter i32)

    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const nan)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.lt (local.get $ax) (local.get $y)) (then (return (local.get $x))))
    (if (f64.lt (local.get $ax) (f64.add (local.get $y) (local.get $y)))
      (then
        (if (result f64) (f64.ge (local.get $x) (f64.const 0.0))
          (then (f64.sub (local.get $x) (local.get $y)))
          (else (f64.add (local.get $x) (local.get $y)))
        )
        (return)
      )
    )

    (local.set $r (local.get $x))
    (local.set $t (f64.mul (local.get $y) (f64.const 134217729.0)))
    (local.set $yh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $y))))
    (local.set $yl (f64.sub (local.get $y) (local.get $yh)))

    (block $done
      (loop $reduce
        (br_if $done (f64.lt (f64.abs (local.get $r)) (local.get $y)))
        (br_if $done (i32.ge_u (local.get $iter) (i32.const 8)))
        (local.set $iter (i32.add (local.get $iter) (i32.const 1)))
        (local.set $q (f64.trunc (f64.div (local.get $r) (local.get $y))))
        (br_if $done (f64.eq (local.get $q) (f64.const 0.0)))
        (local.set $t (f64.mul (local.get $q) (f64.const 134217729.0)))
        (local.set $qh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $q))))
        (local.set $ql (f64.sub (local.get $q) (local.get $qh)))
        (local.set $phi (f64.mul (local.get $q) (local.get $y)))
        (local.set $plo
          (f64.add
            (f64.add
              (f64.add (f64.sub (f64.mul (local.get $qh) (local.get $yh)) (local.get $phi)) (f64.mul (local.get $qh) (local.get $yl)))
              (f64.mul (local.get $ql) (local.get $yh))
            )
            (f64.mul (local.get $ql) (local.get $yl))
          )
        )
        (local.set $r (f64.sub (f64.sub (local.get $r) (local.get $phi)) (local.get $plo)))
        (br $reduce)
      )
    )
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then (if (f64.lt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.add (local.get $r) (local.get $y))))))
      (else (if (f64.gt (local.get $r) (f64.const 0.0)) (then (local.set $r (f64.sub (local.get $r) (local.get $y))))))
    )
    (local.get $r)
  )

  ;; Exact match with @arcward/core floorMod(a, n)
  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod_pos (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (if (result f64) (f64.ge (local.get $w) (local.get $n))
          (then (f64.const 0.0))
          (else (local.get $w))
        )
        (return)
      )
    )
    (local.get $r)
  )

  ;; Bit-exact @arcward/core deltaPosS
  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64)
    (param $C f64) (param $tiles f64) (param $halfTiles f64) (param $halfC f64)
    (result f64)
    (local $dt f64) (local $d f64)
    (local.set $dt (call $fmod_pos (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d (call $fmod_pos (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS))) (local.get $C)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $d))
    )
  )

  ;; Normalise (ts0, s) mod (tiles, 64) matching @arcward/core normalisePos,
  ;; writing normalised results into scalar outTs0@24680 and outS@24688; returns 1 if finite/safe (|ts0|<=1e15 && |s|<=1e15).
  (func $normalise_scalar
    (param $ts0 f64) (param $s f64) (param $tiles f64)
    (result i32)
    (local $ts0Floor f64) (local $sTotal f64) (local $carry f64) (local $ns f64) (local $nts0 f64)
    ;; Fast path when already normalised
    (if
      (i32.and
        (i32.and (f64.ge (local.get $s) (f64.const 0.0)) (f64.lt (local.get $s) (f64.const 64.0)))
        (i32.and
          (f64.eq (f64.floor (local.get $ts0)) (local.get $ts0))
          (i32.and (f64.ge (local.get $ts0) (f64.const 0.0)) (f64.lt (local.get $ts0) (local.get $tiles)))
        )
      )
      (then
        (local.set $nts0 (local.get $ts0))
        (local.set $ns (local.get $s))
      )
      (else
        (local.set $ts0Floor (f64.floor (local.get $ts0)))
        (local.set $sTotal (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $ts0Floor)) (f64.const 64.0))))
        (local.set $carry (f64.floor (f64.div (local.get $sTotal) (f64.const 64.0))))
        (local.set $ns (f64.sub (local.get $sTotal) (f64.mul (local.get $carry) (f64.const 64.0))))
        (if (f64.ge (local.get $ns) (f64.const 64.0))
          (then
            (local.set $ns (f64.const 0.0))
            (local.set $carry (f64.add (local.get $carry) (f64.const 1.0)))
          )
          (else
            (if (f64.lt (local.get $ns) (f64.const 0.0))
              (then (local.set $ns (f64.const 0.0)))
            )
          )
        )
        (local.set $nts0 (call $floor_mod (f64.add (local.get $ts0Floor) (local.get $carry)) (local.get $tiles)))
        (if (f64.eq (local.get $ns) (f64.const 0.0)) (then (local.set $ns (f64.const 0.0))))
      )
    )
    ;; Check <= 1e15 finite safety
    (if
      (i32.or
        (i32.eqz (f64.le (f64.abs (local.get $nts0)) (f64.const 1e15)))
        (i32.eqz (f64.le (f64.abs (local.get $ns)) (f64.const 1e15)))
      )
      (then (return (i32.const 0)))
    )
    (f64.store offset=24680 (i32.const 0) (local.get $nts0))
    (f64.store offset=24688 (i32.const 0) (local.get $ns))
    (i32.const 1)
  )

  ;; Uniform-flow batch RK2 bottle advection across up to 256 drifting bottles over N substeps.
  ;; flowS/flowU/surfaceM/kind/depthM apply uniformly; matches stepRiverBottle substep-for-substep.
  ;; kind: 0=dry/other, 1=river, 2=stream, 3=sea, 4=shallow_pond, etc. (active surface excluding sea: 1|2|4)
  (func (export "advect_uniform_batch")
    (param $count i32) (param $C f64) (param $halfW f64) (param $hDt f64) (param $substeps i32)
    (param $flowS f64) (param $flowU f64) (param $surfaceM f64) (param $isSurface i32) (param $isSea i32) (param $depthM f64)
    (result i32)
    (local $n i32) (local $i i32) (local $step i32) (local $off4 i32) (local $off8 i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64)
    (local $ts0 f64) (local $s f64) (local $u f64) (local $h f64) (local $trav f64) (local $lastT f64)
    (local $stall i32) (local $state i32)
    (local $dry i32) (local $flowMag f64) (local $vx f64) (local $vy f64) (local $vMag f64) (local $scale f64)
    (local $nTs0 f64) (local $nS f64) (local $nU f64) (local $ds f64) (local $du f64) (local $dist f64)
    (local $settled i32) (local $finSurf i32) (local $vxy v128)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.le_s (local.get $substeps) (i32.const 0)))
      (then (return (i32.const 0)))
    )
    (local.set $n (select (i32.const 256) (local.get $count) (i32.gt_s (local.get $count) (i32.const 256))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    (local.set $dry
      (i32.or
        (i32.or (i32.eqz (local.get $isSurface)) (local.get $isSea))
        (i32.eqz (f64.ge (local.get $depthM) (f64.const 0.05)))
      )
    )
    (local.set $finSurf (f64.eq (f64.sub (local.get $surfaceM) (local.get $surfaceM)) (f64.const 0.0)))

    ;; Compute clamped velocity if active surface
    (if (i32.eqz (local.get $dry))
      (then
        (local.set $flowMag (call $hypot2 (local.get $flowS) (local.get $flowU)))
        (if
          (i32.or
            (f64.ne (f64.sub (local.get $flowMag) (local.get $flowMag)) (f64.const 0.0))
            (f64.lt (local.get $flowMag) (f64.const 0.05))
          )
          (then (local.set $flowMag (f64.const -1.0)))
          (else
            (local.set $vxy
              (f64x2.mul
                (f64x2.replace_lane 1 (f64x2.splat (local.get $flowS)) (local.get $flowU))
                (f64x2.splat (f64.const 0.85))))
            (local.set $vx (f64x2.extract_lane 0 (local.get $vxy)))
            (local.set $vy (f64x2.extract_lane 1 (local.get $vxy)))
            (local.set $vMag (call $hypot2 (local.get $vx) (local.get $vy)))
            (if (f64.gt (local.get $vMag) (f64.const 6.0))
              (then
                (local.set $vxy (f64x2.mul (local.get $vxy) (f64x2.splat (f64.div (f64.const 6.0) (local.get $vMag)))))
                (local.set $vx (f64x2.extract_lane 0 (local.get $vxy)))
                (local.set $vy (f64x2.extract_lane 1 (local.get $vxy)))
              )
            )
          )
        )
      )
    )

    (loop $bottles
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $state (i32.load offset=13312 (local.get $off4)))
          (if (i32.ne (local.get $state) (i32.const 0))
            (then
              (local.set $ts0 (f64.load offset=0 (local.get $off8)))
              (local.set $s (f64.load offset=2048 (local.get $off8)))
              (local.set $u (f64.load offset=4096 (local.get $off8)))
              (local.set $h (f64.load offset=6144 (local.get $off8)))
              (local.set $trav (f64.load offset=8192 (local.get $off8)))
              (local.set $lastT (f64.load offset=10240 (local.get $off8)))
              (local.set $stall (i32.load offset=12288 (local.get $off4)))
              (if (i32.or (f64.ne (f64.sub (local.get $trav) (local.get $trav)) (f64.const 0.0)) (f64.lt (local.get $trav) (f64.const 0.0)))
                (then (local.set $trav (f64.const 0.0)))
              )
              (if (f64.ne (f64.sub (local.get $lastT) (local.get $lastT)) (f64.const 0.0))
                (then (local.set $lastT (f64.const 0.0)))
              )

              ;; Initial clamp & finite/normalise check
              (local.set $u (f64.min (local.get $halfW) (f64.max (f64.neg (local.get $halfW)) (local.get $u))))
              (if
                (i32.or
                  (i32.or
                    (f64.ne (f64.sub (local.get $u) (local.get $u)) (f64.const 0.0))
                    (f64.ne (f64.sub (local.get $h) (local.get $h)) (f64.const 0.0))
                  )
                  (i32.eqz (call $normalise_scalar (local.get $ts0) (local.get $s) (local.get $tiles)))
                )
                (then
                  (local.set $i (i32.add (local.get $i) (i32.const 1)))
                  (br $bottles)
                )
              )
              (local.set $ts0 (f64.load offset=24680 (i32.const 0)))
              (local.set $s (f64.load offset=24688 (i32.const 0)))

              (local.set $step (i32.const 0))
              (block $done_sub
                (loop $sub
                  (br_if $done_sub (i32.ge_s (local.get $step) (local.get $substeps)))
                  (if (local.get $dry)
                    (then
                      (if (i32.and (local.get $isSurface) (local.get $finSurf))
                        (then (local.set $h (local.get $surfaceM)))
                      )
                      (local.set $state (i32.const 0))
                      (local.set $stall (i32.const 0))
                      (local.set $lastT (f64.add (local.get $lastT) (local.get $hDt)))
                      (local.set $settled (i32.add (local.get $settled) (i32.const 1)))
                      (br $done_sub)
                    )
                  )
                  (if (f64.lt (local.get $flowMag) (f64.const 0.0))
                    (then
                      (if (local.get $finSurf) (then (local.set $h (local.get $surfaceM))))
                      (local.set $lastT (f64.add (local.get $lastT) (local.get $hDt)))
                      (local.set $stall (i32.add (local.get $stall) (i32.const 1)))
                      (if (i32.ge_s (local.get $stall) (i32.const 2))
                        (then
                          (local.set $state (i32.const 0))
                          (local.set $stall (i32.const 0))
                          (local.set $settled (i32.add (local.get $settled) (i32.const 1)))
                          (br $done_sub)
                        )
                      )
                      (local.set $step (i32.add (local.get $step) (i32.const 1)))
                      (br $sub)
                    )
                  )
                  (local.set $stall (i32.const 0))
                  ;; Uniform water -> v2 == v1, compute next pos directly
                  (local.set $nU (f64.min (local.get $halfW) (f64.max (f64.neg (local.get $halfW)) (f64.add (local.get $u) (f64.mul (local.get $vy) (local.get $hDt))))))
                  (br_if $done_sub (i32.eqz (call $normalise_scalar (local.get $ts0) (f64.add (local.get $s) (f64.mul (local.get $vx) (local.get $hDt))) (local.get $tiles))))
                  (local.set $nTs0 (f64.load offset=24680 (i32.const 0)))
                  (local.set $nS (f64.load offset=24688 (i32.const 0)))
                  (local.set $ds (call $delta_pos_s (local.get $ts0) (local.get $s) (local.get $nTs0) (local.get $nS) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                  (local.set $du (f64.sub (local.get $nU) (local.get $u)))
                  (local.set $dist (call $hypot2 (local.get $ds) (local.get $du)))
                  (if (i32.and (f64.eq (f64.sub (local.get $dist) (local.get $dist)) (f64.const 0.0)) (f64.gt (local.get $dist) (f64.const 0.0)))
                    (then (local.set $trav (f64.add (local.get $trav) (local.get $dist))))
                  )
                  (local.set $ts0 (local.get $nTs0))
                  (local.set $s (local.get $nS))
                  (local.set $u (local.get $nU))
                  (if (local.get $finSurf) (then (local.set $h (local.get $surfaceM))))
                  (local.set $lastT (f64.add (local.get $lastT) (local.get $hDt)))
                  (local.set $step (i32.add (local.get $step) (i32.const 1)))
                  (br $sub)
                )
              )
              (f64.store offset=0 (local.get $off8) (local.get $ts0))
              (f64.store offset=2048 (local.get $off8) (local.get $s))
              (f64.store offset=4096 (local.get $off8) (local.get $u))
              (f64.store offset=6144 (local.get $off8) (local.get $h))
              (f64.store offset=8192 (local.get $off8) (local.get $trav))
              (f64.store offset=10240 (local.get $off8) (local.get $lastT))
              (i32.store offset=12288 (local.get $off4) (local.get $stall))
              (i32.store offset=13312 (local.get $off4) (local.get $state))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $bottles)
        )
      )
    )
    (local.get $settled)
  )

  ;; Visibility + 3D distance + patina scan over count <= 256 artifacts (0 = bottle, 1 = chime).
  (func (export "scan_visible")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64) (param $simTimeS f64)
    (param $bottleRangeM f64) (param $chimeRangeM f64) (param $weatheringWindowS f64)
    (result i32)
    (local $n i32) (local $i i32) (local $off4 i32) (local $off8 i32)
    (local $out4 i32) (local $out8 i32) (local $hits i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64)
    (local $validWindow i32) (local $range f64)
    (local $ds f64) (local $du f64) (local $dh f64) (local $distM f64)
    (local $created f64) (local $ageS f64) (local $patina f64)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 256) (local.get $count) (i32.gt_s (local.get $count) (i32.const 256))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    (local.set $validWindow
      (i32.and
        (f64.eq (f64.sub (local.get $simTimeS) (local.get $simTimeS)) (f64.const 0.0))
        (i32.and
          (f64.eq (f64.sub (local.get $weatheringWindowS) (local.get $weatheringWindowS)) (f64.const 0.0))
          (f64.gt (local.get $weatheringWindowS) (f64.const 0.0))
        )
      )
    )

    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (block $next
            (local.set $range
              (select (local.get $chimeRangeM) (local.get $bottleRangeM) (i32.ne (i32.load offset=12288 (local.get $off4)) (i32.const 0)))
            )
            (local.set $du (f64.sub (f64.load offset=4096 (local.get $off8)) (local.get $origU)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $range))))
            (local.set $dh (f64.sub (f64.load offset=6144 (local.get $off8)) (local.get $origH)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $dh)) (local.get $range))))
            (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=2048 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $range))))
            (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (br_if $next (i32.eqz (f64.le (local.get $distM) (local.get $range))))

            (local.set $patina (f64.const 0.0))
            (if (local.get $validWindow)
              (then
                (local.set $created (f64.load offset=8192 (local.get $off8)))
                (if (f64.eq (f64.sub (local.get $created) (local.get $created)) (f64.const 0.0))
                  (then
                    (local.set $ageS (f64.sub (local.get $simTimeS) (local.get $created)))
                    (if (f64.gt (local.get $ageS) (f64.const 0.0))
                      (then
                        (local.set $patina (f64.min (f64.const 1.0) (f64.div (local.get $ageS) (local.get $weatheringWindowS))))
                      )
                    )
                  )
                )
              )
            )

            (local.set $out4 (i32.shl (local.get $hits) (i32.const 2)))
            (local.set $out8 (i32.shl (local.get $hits) (i32.const 3)))
            (i32.store offset=14336 (local.get $out4) (local.get $i))
            (f64.store offset=15360 (local.get $out8) (local.get $distM))
            (f64.store offset=17408 (local.get $out8) (local.get $patina))
            (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
    (local.get $hits)
  )

  ;; Audible chime distance + quadratic gain + stereo pan scan across count <= 256 chimes.
  (func (export "scan_audible_chimes")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64) (param $rx f64) (param $ry f64) (param $audibleRangeM f64)
    (result i32)
    (local $n i32) (local $i i32) (local $off8 i32) (local $out4 i32) (local $out8 i32) (local $hits i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64)
    (local $ds f64) (local $du f64) (local $dh f64) (local $distM f64)
    (local $t f64) (local $gain f64) (local $horiz f64) (local $raw f64) (local $pan f64)
    (local $vOrigU v128) (local $vOrigH v128) (local $vRange v128) (local $vMask v128) (local $lane i32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 256) (local.get $count) (i32.gt_s (local.get $count) (i32.const 256))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $vOrigU (f64x2.splat (local.get $origU)))
    (local.set $vOrigH (f64x2.splat (local.get $origH)))
    (local.set $vRange (f64x2.splat (local.get $audibleRangeM)))

    (block $done_simd
      (loop $simd
        (br_if $done_simd (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $n)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (local.set $vMask
          (v128.and
            (f64x2.lt (f64x2.abs (f64x2.sub (v128.load offset=4096 (local.get $off8)) (local.get $vOrigU))) (local.get $vRange))
            (f64x2.lt (f64x2.abs (f64x2.sub (v128.load offset=6144 (local.get $off8)) (local.get $vOrigH))) (local.get $vRange))))
        (if (v128.any_true (local.get $vMask))
          (then
            (local.set $lane (i32.const 0))
            (loop $sub_l
              (if (i32.lt_s (local.get $lane) (i32.const 2))
                (then
                  (block $next_l
                    (local.set $off8 (i32.shl (i32.add (local.get $i) (local.get $lane)) (i32.const 3)))
                    (local.set $du (f64.sub (f64.load offset=4096 (local.get $off8)) (local.get $origU)))
                    (br_if $next_l (i32.eqz (f64.lt (f64.abs (local.get $du)) (local.get $audibleRangeM))))
                    (local.set $dh (f64.sub (f64.load offset=6144 (local.get $off8)) (local.get $origH)))
                    (br_if $next_l (i32.eqz (f64.lt (f64.abs (local.get $dh)) (local.get $audibleRangeM))))
                    (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=2048 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                    (br_if $next_l (i32.eqz (f64.lt (f64.abs (local.get $ds)) (local.get $audibleRangeM))))
                    (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
                    (br_if $next_l (i32.eqz (f64.lt (local.get $distM) (local.get $audibleRangeM))))
                    (local.set $t (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $audibleRangeM)))))
                    (local.set $gain (f64.mul (local.get $t) (local.get $t)))
                    (local.set $horiz (call $hypot2 (local.get $ds) (local.get $du)))
                    (local.set $pan (f64.const 0.0))
                    (if (f64.gt (local.get $horiz) (f64.const 1e-6))
                      (then
                        (local.set $raw
                          (f64.div
                            (f64.add (f64.mul (local.get $ds) (local.get $rx)) (f64.mul (local.get $du) (local.get $ry)))
                            (local.get $horiz)))
                        (if (f64.eq (f64.sub (local.get $raw) (local.get $raw)) (f64.const 0.0))
                          (then
                            (local.set $pan (f64.max (f64.const -1.0) (f64.min (f64.const 1.0) (local.get $raw))))
                            (if (f64.eq (local.get $pan) (f64.const 0.0)) (then (local.set $pan (f64.const 0.0))))))))
                    (local.set $out4 (i32.shl (local.get $hits) (i32.const 2)))
                    (local.set $out8 (i32.shl (local.get $hits) (i32.const 3)))
                    (i32.store offset=14336 (local.get $out4) (i32.add (local.get $i) (local.get $lane)))
                    (f64.store offset=15360 (local.get $out8) (local.get $distM))
                    (f64.store offset=19456 (local.get $out8) (local.get $gain))
                    (f64.store offset=21504 (local.get $out8) (local.get $pan))
                    (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
                  )
                  (local.set $lane (i32.add (local.get $lane) (i32.const 1)))
                  (br $sub_l)
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (br $simd)
      )
    )

    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (block $next
            (local.set $du (f64.sub (f64.load offset=4096 (local.get $off8)) (local.get $origU)))
            (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $du)) (local.get $audibleRangeM))))
            (local.set $dh (f64.sub (f64.load offset=6144 (local.get $off8)) (local.get $origH)))
            (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $dh)) (local.get $audibleRangeM))))
            (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=2048 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (br_if $next (i32.eqz (f64.lt (f64.abs (local.get $ds)) (local.get $audibleRangeM))))
            (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (br_if $next (i32.eqz (f64.lt (local.get $distM) (local.get $audibleRangeM))))

            (local.set $t (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $audibleRangeM)))))
            (local.set $gain (f64.mul (local.get $t) (local.get $t)))
            (local.set $horiz (call $hypot2 (local.get $ds) (local.get $du)))
            (local.set $pan (f64.const 0.0))
            (if (f64.gt (local.get $horiz) (f64.const 1e-6))
              (then
                (local.set $raw
                  (f64.div
                    (f64.add (f64.mul (local.get $ds) (local.get $rx)) (f64.mul (local.get $du) (local.get $ry)))
                    (local.get $horiz)
                  )
                )
                (if (f64.eq (f64.sub (local.get $raw) (local.get $raw)) (f64.const 0.0))
                  (then
                    (local.set $pan (f64.max (f64.const -1.0) (f64.min (f64.const 1.0) (local.get $raw))))
                    (if (f64.eq (local.get $pan) (f64.const 0.0)) (then (local.set $pan (f64.const 0.0))))
                  )
                )
              )
            )

            (local.set $out4 (i32.shl (local.get $hits) (i32.const 2)))
            (local.set $out8 (i32.shl (local.get $hits) (i32.const 3)))
            (i32.store offset=14336 (local.get $out4) (local.get $i))
            (f64.store offset=15360 (local.get $out8) (local.get $distM))
            (f64.store offset=19456 (local.get $out8) (local.get $gain))
            (f64.store offset=21504 (local.get $out8) (local.get $pan))
            (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
    (local.get $hits)
  )
)

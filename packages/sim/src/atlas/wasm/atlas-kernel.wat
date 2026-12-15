;; Zero-import WebAssembly spatial ray-snap & 60 Hz arrival-scan kernel
;; for packages/sim/src/atlas (`snapFeatureOnRay` + `stepAtlas` arrival check).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static dense SoA memory layout (ATLAS_KERNEL_MAX_BATCH = 512):
;;   0..4095      f64[512] ts0
;;   4096..8191   f64[512] s
;;   8192..12287  f64[512] u
;;   12288..16383 f64[512] h
;;   16384..20479 f64[512] sizeM
;;   20480..24575 f64[512] score
;;   24576..28671 f64[512] id
;;   28672..30719 i32[512] outIndex
;;   32768..32799 scalar snap winner output: bestScore, bestCos, bestDist, bestId

(module
  (memory (export "memory") 1 1)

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

  ;; Exact IEEE-754 truncated remainder x % y for finite y > 0 using Veltkamp 27-bit split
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

  ;; Bit-exact @arcward/core deltaPosS (skips Veltkamp split when |arg| < modulus)
  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64)
    (param $C f64) (param $tiles f64) (param $halfTiles f64) (param $halfC f64)
    (result f64)
    (local $dt f64) (local $d f64) (local $raw f64)
    (local.set $raw (f64.sub (local.get $bTs0) (local.get $aTs0)))
    (local.set $dt
      (if (result f64) (f64.lt (f64.abs (local.get $raw)) (local.get $tiles))
        (then (local.get $raw))
        (else (call $fmod_pos (local.get $raw) (local.get $tiles)))
      )
    )
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $raw (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS))))
    (local.set $d
      (if (result f64) (f64.lt (f64.abs (local.get $raw)) (local.get $C))
        (then (local.get $raw))
        (else (call $fmod_pos (local.get $raw) (local.get $C)))
      )
    )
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

  ;; 60 Hz player arrival scan over count <= 512 nearby cached features (v128 f64x2 SIMD + tail).
  ;; Writes matching slot indices into outIndex[0..hits-1] at byte offset 28672.
  (func (export "scan_arrivals")
    (param $count i32)
    (param $posTs0 f64) (param $posS f64) (param $posU f64) (param $footH f64)
    (param $C f64) (param $maxArrivalAltM f64)
    (result i32)
    (local $n i32) (local $n2 i32) (local $i i32) (local $off8 i32) (local $hits i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64)
    (local $fh f64) (local $sizeM f64) (local $safeSize f64) (local $maxVertM f64)
    (local $du f64) (local $ds f64)
    (local $zero2 v128) (local $eight2 v128) (local $maxAlt2 v128) (local $footH2 v128) (local $posU2 v128)
    (local $sizeM2 v128) (local $safeSize2 v128) (local $validMask2 v128) (local $pass2 v128)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (f64.ne (f64.sub (local.get $footH) (local.get $footH)) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $n (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    (local.set $n2 (i32.and (local.get $n) (i32.const -2)))
    (local.set $zero2 (f64x2.splat (f64.const 0.0)))
    (local.set $eight2 (f64x2.splat (f64.const 8.0)))
    (local.set $maxAlt2 (f64x2.splat (local.get $maxArrivalAltM)))
    (local.set $footH2 (f64x2.splat (local.get $footH)))
    (local.set $posU2 (f64x2.splat (local.get $posU)))

    (loop $simd_loop
      (if (i32.lt_s (local.get $i) (local.get $n2))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $sizeM2 (v128.load offset=16384 (local.get $off8)))
          (local.set $validMask2
            (v128.and
              (f64x2.eq (f64x2.sub (local.get $sizeM2) (local.get $sizeM2)) (local.get $zero2))
              (f64x2.gt (local.get $sizeM2) (local.get $zero2))
            )
          )
          (local.set $safeSize2 (v128.bitselect (local.get $sizeM2) (local.get $zero2) (local.get $validMask2)))
          (local.set $pass2
            (v128.and
              (f64x2.le
                (f64x2.abs (f64x2.sub (local.get $footH2) (v128.load offset=12288 (local.get $off8))))
                (f64x2.min (local.get $maxAlt2) (f64x2.max (local.get $eight2) (local.get $safeSize2)))
              )
              (f64x2.le
                (f64x2.abs (f64x2.sub (v128.load offset=8192 (local.get $off8)) (local.get $posU2)))
                (local.get $safeSize2)
              )
            )
          )
          (if (v128.any_true (local.get $pass2))
            (then
              ;; Lane 0
              (if (i64.ne (i64x2.extract_lane 0 (local.get $pass2)) (i64.const 0))
                (then
                  (local.set $sizeM (f64.load offset=16384 (local.get $off8)))
                  (local.set $safeSize (f64x2.extract_lane 0 (local.get $safeSize2)))
                  (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $posU)))
                  (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                  (if (i32.and (f64.le (f64.abs (local.get $ds)) (local.get $safeSize)) (f64.le (call $hypot2 (local.get $ds) (local.get $du)) (local.get $sizeM)))
                    (then
                      (i32.store offset=28672 (i32.shl (local.get $hits) (i32.const 2)) (local.get $i))
                      (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
                    )
                  )
                )
              )
              ;; Lane 1
              (if (i64.ne (i64x2.extract_lane 1 (local.get $pass2)) (i64.const 0))
                (then
                  (local.set $off8 (i32.add (local.get $off8) (i32.const 8)))
                  (local.set $sizeM (f64.load offset=16384 (local.get $off8)))
                  (local.set $safeSize (f64x2.extract_lane 1 (local.get $safeSize2)))
                  (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $posU)))
                  (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                  (if (i32.and (f64.le (f64.abs (local.get $ds)) (local.get $safeSize)) (f64.le (call $hypot2 (local.get $ds) (local.get $du)) (local.get $sizeM)))
                    (then
                      (i32.store offset=28672 (i32.shl (local.get $hits) (i32.const 2)) (i32.add (local.get $i) (i32.const 1)))
                      (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
                    )
                  )
                )
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 2)))
          (br $simd_loop)
        )
      )
    )

    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (block $next
            (local.set $sizeM (f64.load offset=16384 (local.get $off8)))
            (local.set $safeSize
              (if (result f64) (i32.and (f64.eq (f64.sub (local.get $sizeM) (local.get $sizeM)) (f64.const 0.0)) (f64.gt (local.get $sizeM) (f64.const 0.0)))
                (then (local.get $sizeM))
                (else (f64.const 0.0))
              )
            )
            ;; Vertical arrival band check: |footH - f.h| <= min(maxArrivalAltM, max(8, safeSize))
            (local.set $fh (f64.load offset=12288 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fh) (local.get $fh)) (f64.const 0.0)))
            (local.set $maxVertM (f64.min (local.get $maxArrivalAltM) (f64.max (f64.const 8.0) (local.get $safeSize))))
            (br_if $next (i32.eqz (f64.le (f64.abs (f64.sub (local.get $footH) (local.get $fh))) (local.get $maxVertM))))

            ;; Horizontal arrival footprint check: hypot2(ds, du) <= f.sizeM
            (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $posU)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $safeSize))))
            (local.set $ds (call $delta_pos_s (local.get $posTs0) (local.get $posS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $safeSize))))
            (br_if $next (i32.eqz (f64.le (call $hypot2 (local.get $ds) (local.get $du)) (local.get $sizeM))))

            (i32.store offset=28672 (i32.shl (local.get $hits) (i32.const 2)) (local.get $i))
            (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
    (local.get $hits)
  )

  ;; Angular cone snapping of survey ray (origin, unit dir dx/dy/dz) over count <= 512 candidates.
  ;; Returns best slot index [0, count-1] or -1, and stores (bestScore, bestCos, bestDist, bestId) at 32768..32799.
  (func (export "snap_ray")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $dx f64) (param $dy f64) (param $dz f64)
    (param $C f64) (param $hasHitLimit i32) (param $hitDistM f64) (param $cosLimit f64)
    (result i32)
    (local $n i32) (local $i i32) (local $off8 i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64)
    (local $bestIdx i32) (local $bestScore f64) (local $bestCos f64) (local $bestDist f64) (local $bestId f64)
    (local $fts0 f64) (local $fs f64) (local $fu f64) (local $fh f64) (local $fscore f64) (local $fsize f64) (local $fid f64)
    (local $safeSize f64) (local $ds f64) (local $du f64) (local $dh f64) (local $dist f64) (local $cosAngle f64)
    (local $win i32)

    (local.set $bestIdx (i32.const -1))
    (local.set $bestScore (f64.const -inf))
    (local.set $bestCos (f64.const -inf))
    (local.set $bestDist (f64.const inf))
    (local.set $bestId (f64.const inf))

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const -1))))
    (local.set $n (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (block $next
            (local.set $fscore (f64.load offset=20480 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fscore) (local.get $fscore)) (f64.const 0.0)))
            (br_if $next (i32.and (i32.ge_s (local.get $bestIdx) (i32.const 0)) (f64.lt (local.get $fscore) (local.get $bestScore))))
            (local.set $fts0 (f64.load offset=0 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fts0) (local.get $fts0)) (f64.const 0.0)))
            (local.set $fs (f64.load offset=4096 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fs) (local.get $fs)) (f64.const 0.0)))
            (local.set $fu (f64.load offset=8192 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fu) (local.get $fu)) (f64.const 0.0)))
            (local.set $fh (f64.load offset=12288 (local.get $off8)))
            (br_if $next (f64.ne (f64.sub (local.get $fh) (local.get $fh)) (f64.const 0.0)))

            (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (local.get $fts0) (local.get $fs) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (local.set $du (f64.sub (local.get $fu) (local.get $origU)))
            (local.set $dh (f64.sub (local.get $fh) (local.get $origH)))
            (local.set $dist (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (br_if $next (i32.eqz (i32.and (f64.eq (f64.sub (local.get $dist) (local.get $dist)) (f64.const 0.0)) (f64.gt (local.get $dist) (f64.const 1e-3)))))

            (if (local.get $hasHitLimit)
              (then
                (local.set $fsize (f64.load offset=16384 (local.get $off8)))
                (local.set $safeSize
                  (if (result f64) (i32.and (f64.eq (f64.sub (local.get $fsize) (local.get $fsize)) (f64.const 0.0)) (f64.gt (local.get $fsize) (f64.const 0.0)))
                    (then (local.get $fsize))
                    (else (f64.const 0.0))
                  )
                )
                (br_if $next (f64.gt (local.get $dist) (f64.add (local.get $hitDistM) (f64.max (local.get $safeSize) (f64.const 25.0)))))
              )
            )

            (local.set $cosAngle
              (f64.add
                (f64.add (f64.mul (f64.div (local.get $ds) (local.get $dist)) (local.get $dx)) (f64.mul (f64.div (local.get $du) (local.get $dist)) (local.get $dy)))
                (f64.mul (f64.div (local.get $dh) (local.get $dist)) (local.get $dz))
              )
            )
            (br_if $next (i32.eqz (f64.ge (local.get $cosAngle) (local.get $cosLimit))))

            (local.set $fid (f64.load offset=24576 (local.get $off8)))
            (local.set $win (i32.const 0))
            (if (i32.lt_s (local.get $bestIdx) (i32.const 0))
              (then (local.set $win (i32.const 1)))
              (else
                (if (f64.gt (local.get $fscore) (local.get $bestScore))
                  (then (local.set $win (i32.const 1)))
                  (else
                    (if (f64.eq (local.get $fscore) (local.get $bestScore))
                      (then
                        (if (f64.gt (local.get $cosAngle) (local.get $bestCos))
                          (then (local.set $win (i32.const 1)))
                          (else
                            (if (f64.eq (local.get $cosAngle) (local.get $bestCos))
                              (then
                                (if (f64.lt (local.get $dist) (local.get $bestDist))
                                  (then (local.set $win (i32.const 1)))
                                  (else
                                    (if (i32.and (f64.eq (local.get $dist) (local.get $bestDist)) (f64.lt (local.get $fid) (local.get $bestId)))
                                      (then (local.set $win (i32.const 1)))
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
              )
            )

            (if (local.get $win)
              (then
                (local.set $bestIdx (local.get $i))
                (local.set $bestScore (local.get $fscore))
                (local.set $bestCos (local.get $cosAngle))
                (local.set $bestDist (local.get $dist))
                (local.set $bestId (local.get $fid))
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )

    (f64.store offset=32768 (i32.const 0) (local.get $bestScore))
    (f64.store offset=32776 (i32.const 0) (local.get $bestCos))
    (f64.store offset=32784 (i32.const 0) (local.get $bestDist))
    (f64.store offset=32792 (i32.const 0) (local.get $bestId))
    (local.get $bestIdx)
  )
)

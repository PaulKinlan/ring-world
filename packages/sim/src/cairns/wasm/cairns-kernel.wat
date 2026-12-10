;; Zero-import WebAssembly spatial proximity, visibility & weathering-patina kernel
;; for packages/sim/src/cairns (`stepCairns` 60 Hz auto-recharge scan + `queryVisible`).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static dense SoA memory layout (CAIRN_KERNEL_MAX_BATCH = 512):
;;   0..4095      f64[512] ts0              (cairn tile index along ring)
;;   4096..8191   f64[512] s                (cairn local tile offset s, m)
;;   8192..12287  f64[512] u                (cairn cross-ring offset u, m)
;;   12288..16383 f64[512] h                (cairn elevation h, m)
;;   16384..20479 f64[512] lastVisitedSimS  (sim time of last visit/recharge, s)
;;   20480..22527 i32[512] kind             (0 = trail, 1 = beacon)
;;   22528..24575 i32[512] outIndex         (matching slot indices)
;;   24576..28671 f64[512] outDistM         (exact overflow-safe 3D distance, m)
;;   28672..32767 f64[512] outPatina        (deterministic weathering patina [0, 1])

(module
  (memory (export "memory") 1 1)

  ;; Exact IEEE-754 truncated remainder x % y for finite positive y > 0.
  ;; Fast paths for |x| < y and |x| < 2*y cover >99.99% of ring positions with 0 mul/div;
  ;; general path uses Veltkamp 27-bit split twoProd for 106-bit exact product reduction.
  (func $fmod_pos (param $x f64) (param $y f64) (result f64)
    (local $ax f64)
    (local $r f64)
    (local $q f64)
    (local $t f64)
    (local $qh f64)
    (local $ql f64)
    (local $yh f64)
    (local $yl f64)
    (local $phi f64)
    (local $plo f64)
    (local $iter i32)

    ;; Non-finite x -> NaN
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const nan)))
    )

    (local.set $ax (f64.abs (local.get $x)))
    ;; Fast path 1: |x| < y
    (if (f64.lt (local.get $ax) (local.get $y))
      (then (return (local.get $x)))
    )
    ;; Fast path 2: y <= |x| < 2*y
    (if (f64.lt (local.get $ax) (f64.add (local.get $y) (local.get $y)))
      (then
        (if (f64.ge (local.get $x) (f64.const 0.0))
          (then (return (f64.sub (local.get $x) (local.get $y))))
          (else (return (f64.add (local.get $x) (local.get $y))))
        )
      )
    )

    ;; General path: Veltkamp-split reduction loop
    (local.set $r (local.get $x))
    ;; Pre-split y once: t = y * 134217729.0; yh = t - (t - y); yl = y - yh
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

        ;; Split q
        (local.set $t (f64.mul (local.get $q) (f64.const 134217729.0)))
        (local.set $qh (f64.sub (local.get $t) (f64.sub (local.get $t) (local.get $q))))
        (local.set $ql (f64.sub (local.get $q) (local.get $qh)))

        ;; twoProd(q, y) -> (phi, plo)
        (local.set $phi (f64.mul (local.get $q) (local.get $y)))
        (local.set $plo
          (f64.add
            (f64.add
              (f64.add
                (f64.sub (f64.mul (local.get $qh) (local.get $yh)) (local.get $phi))
                (f64.mul (local.get $qh) (local.get $yl))
              )
              (f64.mul (local.get $ql) (local.get $yh))
            )
            (f64.mul (local.get $ql) (local.get $yl))
          )
        )
        (local.set $r (f64.sub (f64.sub (local.get $r) (local.get $phi)) (local.get $plo)))
        (br $reduce)
      )
    )

    ;; Restore truncated-remainder sign convention matching JS `%`
    (if (f64.ge (local.get $x) (f64.const 0.0))
      (then
        (if (f64.lt (local.get $r) (f64.const 0.0))
          (then (local.set $r (f64.add (local.get $r) (local.get $y))))
        )
      )
      (else
        (if (f64.gt (local.get $r) (f64.const 0.0))
          (then (local.set $r (f64.sub (local.get $r) (local.get $y))))
        )
      )
    )
    (local.get $r)
  )

  ;; Bit-exact match with @arcward/core `deltaPosS(origin, target, C)`.
  ;; Caller passes precomputed tiles = C / 64, halfTiles = tiles * 0.5, halfC = C * 0.5.
  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64)
    (param $bTs0 f64) (param $bS f64)
    (param $C f64) (param $tiles f64) (param $halfTiles f64) (param $halfC f64)
    (result f64)
    (local $dt f64)
    (local $d f64)

    (local.set $dt
      (call $fmod_pos (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles))
    )
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )

    (local.set $d
      (call $fmod_pos
        (f64.add
          (f64.mul (local.get $dt) (f64.const 64.0))
          (f64.sub (local.get $bS) (local.get $aS))
        )
        (local.get $C)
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

    ;; Canonicalize -0.0 -> +0.0 (`return d === 0 ? 0 : d`)
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $d))
    )
  )

  ;; 60 Hz proximity auto-recharge scan across count <= 512 cairns.
  ;; Writes matching indices to outIndex[0..hits-1] at byte offset 22528.
  (func (export "scan_recharge")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64)
    (param $simTimeS f64)
    (param $minAgeS f64)
    (param $radiusSq f64)
    (result i32)
    (local $n i32)
    (local $i i32)
    (local $off8 i32)
    (local $hits i32)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $halfC f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $n
      (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512)))
    )

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    (loop $loop
      (if (i32.lt_s (local.get $i) (local.get $n))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (block $next
            ;; Skip recently visited cairns (`simTimeS - lastVisitedSimS < minAgeS`)
            (br_if $next
              (f64.lt
                (f64.sub
                  (local.get $simTimeS)
                  (f64.load offset=16384 (local.get $off8))
                )
                (local.get $minAgeS)
              )
            )

            ;; Fast cross-ring & elevation reject before deltaPosS wrap
            (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
            (br_if $next (f64.gt (f64.mul (local.get $du) (local.get $du)) (local.get $radiusSq)))
            (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
            (br_if $next
              (f64.gt
                (f64.add (f64.mul (local.get $du) (local.get $du)) (f64.mul (local.get $dh) (local.get $dh)))
                (local.get $radiusSq)
              )
            )

            (local.set $ds
              (call $delta_pos_s
                (local.get $origTs0) (local.get $origS)
                (f64.load offset=0 (local.get $off8))
                (f64.load offset=4096 (local.get $off8))
                (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)
              )
            )

            (if
              (f64.le
                (f64.add
                  (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))
                  (f64.mul (local.get $dh) (local.get $dh))
                )
                (local.get $radiusSq)
              )
              (then
                (i32.store offset=22528 (i32.shl (local.get $hits) (i32.const 2)) (local.get $i))
                (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
              )
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
    (local.get $hits)
  )

  ;; Visibility range + overflow-safe 3D distance + weathering patina scan across count <= 512 cairns.
  ;; Writes outIndex (22528), outDistM (24576), outPatina (28672) and returns visible count.
  (func (export "scan_visible")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64)
    (param $simTimeS f64)
    (param $trailRangeM f64)
    (param $beaconRangeM f64)
    (param $weatheringWindowS f64)
    (result i32)
    (local $n i32)
    (local $i i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $out4 i32)
    (local $out8 i32)
    (local $hits i32)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $halfC f64)
    (local $validWindow i32)
    (local $range f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $ax f64)
    (local $ay f64)
    (local $az f64)
    (local $m f64)
    (local $sx f64)
    (local $sy f64)
    (local $sz f64)
    (local $distM f64)
    (local $lastVis f64)
    (local $ageS f64)
    (local $patina f64)

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $n
      (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512)))
    )

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))

    ;; Pre-check simTimeS finite & weatheringWindowS finite positive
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
            ;; Range per kind (0 = trail, 1 = beacon)
            (local.set $range
              (select
                (local.get $beaconRangeM)
                (local.get $trailRangeM)
                (i32.ne (i32.load offset=20480 (local.get $off4)) (i32.const 0))
              )
            )

            ;; Cross-ring & elevation cheap AABB reject before deltaPosS
            (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
            (local.set $ay (f64.abs (local.get $du)))
            (br_if $next (i32.eqz (f64.le (local.get $ay) (local.get $range))))
            (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
            (local.set $az (f64.abs (local.get $dh)))
            (br_if $next (i32.eqz (f64.le (local.get $az) (local.get $range))))

            (local.set $ds
              (call $delta_pos_s
                (local.get $origTs0) (local.get $origS)
                (f64.load offset=0 (local.get $off8))
                (f64.load offset=4096 (local.get $off8))
                (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)
              )
            )
            (local.set $ax (f64.abs (local.get $ds)))
            (local.set $m (f64.max (f64.max (local.get $ax) (local.get $ay)) (local.get $az)))
            ;; Rejects m > range AND any NaN/Infinity in one check
            (br_if $next (i32.eqz (f64.le (local.get $m) (local.get $range))))

            ;; Overflow-safe 3D Euclidean distance
            (if (f64.eq (local.get $m) (f64.const 0.0))
              (then (local.set $distM (f64.const 0.0)))
              (else
                (local.set $sx (f64.div (local.get $ax) (local.get $m)))
                (local.set $sy (f64.div (local.get $ay) (local.get $m)))
                (local.set $sz (f64.div (local.get $az) (local.get $m)))
                (local.set $distM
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
              )
            )
            (br_if $next (i32.eqz (f64.le (local.get $distM) (local.get $range))))

            ;; Deterministic weathering patina in [0, 1]
            (local.set $patina (f64.const 0.0))
            (if (local.get $validWindow)
              (then
                (local.set $lastVis (f64.load offset=16384 (local.get $off8)))
                (if (f64.eq (f64.sub (local.get $lastVis) (local.get $lastVis)) (f64.const 0.0))
                  (then
                    (local.set $ageS (f64.sub (local.get $simTimeS) (local.get $lastVis)))
                    (if (f64.gt (local.get $ageS) (f64.const 0.0))
                      (then
                        (local.set $patina (f64.div (local.get $ageS) (local.get $weatheringWindowS)))
                        (if (f64.gt (local.get $patina) (f64.const 1.0))
                          (then (local.set $patina (f64.const 1.0)))
                        )
                      )
                    )
                  )
                )
              )
            )

            (local.set $out4 (i32.shl (local.get $hits) (i32.const 2)))
            (local.set $out8 (i32.shl (local.get $hits) (i32.const 3)))
            (i32.store offset=22528 (local.get $out4) (local.get $i))
            (f64.store offset=24576 (local.get $out8) (local.get $distM))
            (f64.store offset=28672 (local.get $out8) (local.get $patina))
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

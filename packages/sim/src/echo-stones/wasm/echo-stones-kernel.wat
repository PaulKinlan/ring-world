;; Zero-import WebAssembly spatial proximity, weathering-patina & acoustic resonance kernel
;; for packages/sim/src/echo-stones (`RingEchoStoneLog.queryNearby` + batched acoustic scans).
;;
;; Single static 64 KiB page (0 memory.grow, 0 imports, <= 4,096 B compiled binary).
;; Static dense SoA memory layout (ECHO_STONE_KERNEL_MAX_BATCH = 512):
;;   0..4095      f64[512] ts0         (stone tile index along ring)
;;   4096..8191   f64[512] s           (stone local tile offset s, m)
;;   8192..12287  f64[512] u           (stone cross-ring offset u, m)
;;   12288..16383 f64[512] h           (stone elevation h, m)
;;   16384..20479 f64[512] createdSimS (stone creation sim time, s)
;;   20480..22527 i32[512] outIndex    (matching slot indices)
;;   22528..26623 f64[512] outDistM    (overflow-safe 3D Euclidean distance, m)
;;   26624..30719 f64[512] outPatina   (deterministic patina [0, 1])
;;   30720..34815 f64[512] outGain     (quadratic acoustic proximity gain (0, 1])
;;   34816..38911 f64[512] outPan      (stereo pan [-1, 1], canonical +0)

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

  ;; Nearby Echo-Stones distance + patina scan over count <= 512 stones (distM <= maxDistM).
  (func (export "scan_nearby")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64) (param $simTimeS f64) (param $maxDistM f64) (param $weatheringWindowS f64)
    (result i32)
    (local $n i32) (local $i i32) (local $off8 i32) (local $out4 i32) (local $out8 i32) (local $hits i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64) (local $validWindow i32)
    (local $ds f64) (local $du f64) (local $dh f64) (local $distM f64)
    (local $created f64) (local $ageS f64) (local $patina f64)
    (local $vOrigU v128) (local $vOrigH v128) (local $vRange v128) (local $lane i32)

    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $n (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512))))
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

    (local.set $vOrigU (f64x2.splat (local.get $origU)))
    (local.set $vOrigH (f64x2.splat (local.get $origH)))
    (local.set $vRange (f64x2.splat (local.get $maxDistM)))

    (block $done_simd
      (loop $simd
        (br_if $done_simd (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $n)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (if
          (v128.any_true
            (v128.and
              (f64x2.le (f64x2.abs (f64x2.sub (v128.load offset=8192 (local.get $off8)) (local.get $vOrigU))) (local.get $vRange))
              (f64x2.le (f64x2.abs (f64x2.sub (v128.load offset=12288 (local.get $off8)) (local.get $vOrigH))) (local.get $vRange))))
          (then
            (local.set $lane (i32.const 0))
            (loop $sub_l
              (if (i32.lt_s (local.get $lane) (i32.const 2))
                (then
                  (block $next_l
                    (local.set $off8 (i32.shl (i32.add (local.get $i) (local.get $lane)) (i32.const 3)))
                    (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $maxDistM))))
                    (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $dh)) (local.get $maxDistM))))
                    (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $maxDistM))))
                    (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
                    (br_if $next_l (i32.eqz (f64.le (local.get $distM) (local.get $maxDistM))))
                    (local.set $patina (f64.const 0.0))
                    (if (local.get $validWindow)
                      (then
                        (local.set $created (f64.load offset=16384 (local.get $off8)))
                        (if (f64.eq (f64.sub (local.get $created) (local.get $created)) (f64.const 0.0))
                          (then
                            (local.set $ageS (f64.sub (local.get $simTimeS) (local.get $created)))
                            (if (f64.gt (local.get $ageS) (f64.const 0.0))
                              (then (local.set $patina (f64.min (f64.const 1.0) (f64.div (local.get $ageS) (local.get $weatheringWindowS))))))))))
                    (local.set $out4 (i32.shl (local.get $hits) (i32.const 2)))
                    (local.set $out8 (i32.shl (local.get $hits) (i32.const 3)))
                    (i32.store offset=20480 (local.get $out4) (i32.add (local.get $i) (local.get $lane)))
                    (f64.store offset=22528 (local.get $out8) (local.get $distM))
                    (f64.store offset=26624 (local.get $out8) (local.get $patina))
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
            (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $maxDistM))))
            (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $dh)) (local.get $maxDistM))))
            (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $maxDistM))))
            (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (br_if $next (i32.eqz (f64.le (local.get $distM) (local.get $maxDistM))))

            (local.set $patina (f64.const 0.0))
            (if (local.get $validWindow)
              (then
                (local.set $created (f64.load offset=16384 (local.get $off8)))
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
            (i32.store offset=20480 (local.get $out4) (local.get $i))
            (f64.store offset=22528 (local.get $out8) (local.get $distM))
            (f64.store offset=26624 (local.get $out8) (local.get $patina))
            (local.set $hits (i32.add (local.get $hits) (i32.const 1)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $loop)
        )
      )
    )
    (local.get $hits)
  )

  ;; Acoustic resonance + quadratic gain + stereo pan scan over count <= 512 stones.
  (func (export "scan_resonance")
    (param $count i32)
    (param $origTs0 f64) (param $origS f64) (param $origU f64) (param $origH f64)
    (param $C f64) (param $simTimeS f64) (param $rx f64) (param $ry f64)
    (param $audibleRangeM f64) (param $humRangeM f64) (param $weatheringWindowS f64)
    (result i32)
    (local $n i32) (local $i i32) (local $off8 i32) (local $out4 i32) (local $out8 i32) (local $hits i32)
    (local $tiles f64) (local $halfTiles f64) (local $halfC f64) (local $validWindow i32)
    (local $ds f64) (local $du f64) (local $dh f64) (local $distM f64)
    (local $t f64) (local $gain f64) (local $horiz f64) (local $raw f64) (local $pan f64)
    (local $created f64) (local $ageS f64) (local $patina f64)
    (local $vOrigU v128) (local $vOrigH v128) (local $vRange v128) (local $lane i32)

    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (f64.le (local.get $audibleRangeM) (f64.const 0.0)))
      (then (return (i32.const 0)))
    )
    (local.set $n (select (i32.const 512) (local.get $count) (i32.gt_s (local.get $count) (i32.const 512))))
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

    (local.set $vOrigU (f64x2.splat (local.get $origU)))
    (local.set $vOrigH (f64x2.splat (local.get $origH)))
    (local.set $vRange (f64x2.splat (local.get $audibleRangeM)))

    (block $done_simd
      (loop $simd
        (br_if $done_simd (i32.gt_s (i32.add (local.get $i) (i32.const 2)) (local.get $n)))
        (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
        (if
          (v128.any_true
            (v128.and
              (f64x2.le (f64x2.abs (f64x2.sub (v128.load offset=8192 (local.get $off8)) (local.get $vOrigU))) (local.get $vRange))
              (f64x2.le (f64x2.abs (f64x2.sub (v128.load offset=12288 (local.get $off8)) (local.get $vOrigH))) (local.get $vRange))))
          (then
            (local.set $lane (i32.const 0))
            (loop $sub_l
              (if (i32.lt_s (local.get $lane) (i32.const 2))
                (then
                  (block $next_l
                    (local.set $off8 (i32.shl (i32.add (local.get $i) (local.get $lane)) (i32.const 3)))
                    (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $audibleRangeM))))
                    (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $dh)) (local.get $audibleRangeM))))
                    (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
                    (br_if $next_l (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $audibleRangeM))))
                    (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
                    (br_if $next_l (i32.eqz (f64.le (local.get $distM) (local.get $audibleRangeM))))
                    (local.set $patina (f64.const 0.0))
                    (if (local.get $validWindow)
                      (then
                        (local.set $created (f64.load offset=16384 (local.get $off8)))
                        (if (f64.eq (f64.sub (local.get $created) (local.get $created)) (f64.const 0.0))
                          (then
                            (local.set $ageS (f64.sub (local.get $simTimeS) (local.get $created)))
                            (if (f64.gt (local.get $ageS) (f64.const 0.0))
                              (then (local.set $patina (f64.min (f64.const 1.0) (f64.div (local.get $ageS) (local.get $weatheringWindowS))))))))))
                    (local.set $t (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $audibleRangeM)))))
                    (local.set $gain (f64.mul (local.get $t) (local.get $t)))
                    (if (i32.and (f64.gt (local.get $humRangeM) (f64.const 0.0)) (f64.le (local.get $distM) (local.get $humRangeM)))
                      (then
                        (local.set $t (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $humRangeM))))
                        (local.set $gain (f64.min (f64.const 1.0) (f64.add (local.get $gain) (f64.mul (f64.const 0.25) (f64.mul (local.get $t) (local.get $t))))))))
                    (local.set $gain (f64.mul (local.get $gain) (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.15) (local.get $patina)))))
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
                    (i32.store offset=20480 (local.get $out4) (i32.add (local.get $i) (local.get $lane)))
                    (f64.store offset=22528 (local.get $out8) (local.get $distM))
                    (f64.store offset=26624 (local.get $out8) (local.get $patina))
                    (f64.store offset=30720 (local.get $out8) (local.get $gain))
                    (f64.store offset=34816 (local.get $out8) (local.get $pan))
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
            (local.set $du (f64.sub (f64.load offset=8192 (local.get $off8)) (local.get $origU)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $du)) (local.get $audibleRangeM))))
            (local.set $dh (f64.sub (f64.load offset=12288 (local.get $off8)) (local.get $origH)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $dh)) (local.get $audibleRangeM))))
            (local.set $ds (call $delta_pos_s (local.get $origTs0) (local.get $origS) (f64.load offset=0 (local.get $off8)) (f64.load offset=4096 (local.get $off8)) (local.get $C) (local.get $tiles) (local.get $halfTiles) (local.get $halfC)))
            (br_if $next (i32.eqz (f64.le (f64.abs (local.get $ds)) (local.get $audibleRangeM))))
            (local.set $distM (call $hypot3 (local.get $ds) (local.get $du) (local.get $dh)))
            (br_if $next (i32.eqz (f64.le (local.get $distM) (local.get $audibleRangeM))))

            (local.set $patina (f64.const 0.0))
            (if (local.get $validWindow)
              (then
                (local.set $created (f64.load offset=16384 (local.get $off8)))
                (if (f64.eq (f64.sub (local.get $created) (local.get $created)) (f64.const 0.0))
                  (then
                    (local.set $ageS (f64.sub (local.get $simTimeS) (local.get $created)))
                    (if (f64.gt (local.get $ageS) (f64.const 0.0))
                      (then (local.set $patina (f64.min (f64.const 1.0) (f64.div (local.get $ageS) (local.get $weatheringWindowS)))))
                    )
                  )
                )
              )
            )

            ;; Acoustic resonance envelope: base quadratic falloff + 0.25x hum boost within humRangeM, patina mellows 15%
            (local.set $t (f64.max (f64.const 0.0) (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $audibleRangeM)))))
            (local.set $gain (f64.mul (local.get $t) (local.get $t)))
            (if (i32.and (f64.gt (local.get $humRangeM) (f64.const 0.0)) (f64.le (local.get $distM) (local.get $humRangeM)))
              (then
                (local.set $t (f64.sub (f64.const 1.0) (f64.div (local.get $distM) (local.get $humRangeM))))
                (local.set $gain (f64.min (f64.const 1.0) (f64.add (local.get $gain) (f64.mul (f64.const 0.25) (f64.mul (local.get $t) (local.get $t))))))
              )
            )
            (local.set $gain (f64.mul (local.get $gain) (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.15) (local.get $patina)))))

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
            (i32.store offset=20480 (local.get $out4) (local.get $i))
            (f64.store offset=22528 (local.get $out8) (local.get $distM))
            (f64.store offset=26624 (local.get $out8) (local.get $patina))
            (f64.store offset=30720 (local.get $out8) (local.get $gain))
            (f64.store offset=34816 (local.get $out8) (local.get $pan))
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

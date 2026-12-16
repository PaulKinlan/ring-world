;; Hand-written zero-import WebAssembly Pass-2 habitat/slope filter, exact rank sorter,
;; same-cell collision suppressor, and 8-float instance packer
;; (`Refs #1203`, `packages/worldgen/src/life/placement/wasm/pass2-batch/`).
;;
;; Bit-exact (0-ULP IEEE-754 f64 + xxHash32) parity with `density.ts` and `place.ts`.
;; Strictly <= 4,096 bytes, 0 imports, static 8-page linear memory (0 `memory.grow`).
;;
;; Memory layout (8 pages = 524,288 bytes, CHUNK_CAP = 2,048, MAX_PTS = 4,096):
;;   0       ..     63 : RING_CFG (waterLevelM=0, foundationBandM=8, mcSnow=16, mcRock=24, mcSand=32, mcGrass=40)
;;   64      ..   2111 : SP_TABLE[32] x 64 B (altMinM, altMaxM, altEdgeM, waterAff, slopeMax, slopeMax085, mask:i32, attrSeed:i32)
;;   2112    ..   2143 : TILE_CFG (carveMode:i32=2112, baseCellHi:i32=2116, baseCellU:i32=2120, acceptedTotal:i32=2124)
;;   4096    ..  12287 : CAND_DS[2048] (f32)
;;   12288   ..  20479 : CAND_DU[2048] (f32)
;;   20480   ..  36863 : CAND_U_ACCEPT[2048] (f64)
;;   36864   ..  53247 : CAND_PRE_W[2048] (f64)
;;   53248   ..  69631 : CAND_PRE_COV[2048] (f64)
;;   69632   ..  77823 : CAND_SP[2048] (i32)
;;   77824   ..  86015 : CAND_RANK[2048] (u32)
;;   86016   ..  90111 : CAND_CELL[2048] (u16)
;;   90112   ..  98303 : CAND_CELL_LO[2048] (i32)
;;   98304   .. 106495 : SPATIAL_ORD[2048] (i32)
;;   106496  .. 122879 : S_UABS[2048] (f64)
;;   122880  .. 139263 : S_CENTER_H[2048] (f64)
;;   139264  .. 155647 : S_SURF_M[2048] (f64)
;;   155648  .. 172031 : S_BASE_COV[2048] (f64)
;;   172032  .. 188415 : S_BASE_PROB[2048] (f64)
;;   188416  .. 204799 : S_SNOWLINE[2048] (f64)
;;   204800  .. 221183 : S_BEST_MAT[2048] (f64)
;;   221184  .. 237567 : S_DHDS[2048] (f64)
;;   237568  .. 245759 : SURV1[2048] (i32)
;;   245760  .. 253951 : SURV2[2048] (i32)
;;   253952  .. 262143 : ACCEPTED[2048] (i32)
;;   262144  .. 294911 : PT_H[4096] (f64)
;;   294912  .. 311295 : CELL_HEAD[4096] (i32)
;;   311296  .. 327679 : EMIT_DS[4096] (f32)
;;   327680  .. 344063 : EMIT_DU[4096] (f32)
;;   344064  .. 360447 : EMIT_NEXT[4096] (i32)
;;   360448  .. 491519 : OUT_INSTANCES[4096 * 8] (f32)
;;   491520  .. 507903 : S_LAPS[2048] (f64)

(module
  (memory (export "mem") 8 8)

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x))

  (func $ss (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (call $clamp (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))) (f64.const 0.0) (f64.const 1.0)))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  (func $inv_ss (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (if (result f64) (f64.le (local.get $x) (local.get $e0))
      (then (f64.const 1.0))
      (else (f64.sub (f64.const 1.0) (call $ss (local.get $e0) (local.get $e1) (local.get $x))))))

  (func $lane_vec (param $h v128) (param $v v128) (result v128)
    (local $t v128)
    (local.set $t (i32x4.add (local.get $h) (i32x4.mul (local.get $v) (i32x4.splat (i32.const 0xc2b2ae3d)))))
    (i32x4.mul
      (v128.or (i32x4.shl (local.get $t) (i32.const 17)) (i32x4.shr_u (local.get $t) (i32.const 15)))
      (i32x4.splat (i32.const 0x27d4eb2f))))

  (func $hash2_pair (param $seed0 i32) (param $seed1 i32) (param $x i32) (param $y i32) (result v128)
    (local $h v128)
    (local.set $h
      (i32x4.add
        (i32x4.replace_lane 1 (i32x4.splat (local.get $seed0)) (local.get $seed1))
        (i32x4.splat (i32.const 0x165667b9))))
    (local.set $h (call $lane_vec (call $lane_vec (local.get $h) (i32x4.splat (local.get $x))) (i32x4.splat (local.get $y))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 15))) (i32x4.splat (i32.const 0x85ebca77))))
    (local.set $h (i32x4.mul (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 13))) (i32x4.splat (i32.const 0xc2b2ae3d))))
    (v128.xor (local.get $h) (i32x4.shr_u (local.get $h) (i32.const 16))))

  (func $max_mat (param $mask i32) (param $h f64) (param $snowLine f64) (result f64)
    (local $best f64)
    (if (i32.and (f64.ge (local.get $h) (local.get $snowLine)) (i32.and (local.get $mask) (i32.const 1)))
      (then (local.set $best (f64.max (local.get $best) (f64.load (i32.const 16))))))
    (if (i32.and (local.get $mask) (i32.const 2))
      (then (local.set $best (f64.max (local.get $best) (f64.load (i32.const 24))))))
    (if (f64.lt (local.get $h) (f64.const 700.0))
      (then
        (if (i32.and (f64.le (local.get $h) (f64.const 18.0)) (i32.ne (i32.and (local.get $mask) (i32.const 4)) (i32.const 0)))
          (then (local.set $best (f64.max (local.get $best) (f64.load (i32.const 32))))))
        (if (i32.and (local.get $mask) (i32.const 8))
          (then (local.set $best (f64.max (local.get $best) (f64.load (i32.const 40))))))))
    (local.get $best))

  (func (export "filter_center") (param $n i32) (result i32)
    (local $k i32) (local $k8 i32) (local $idx i32) (local $idx8 i32) (local $spPtr i32)
    (local $h f64) (local $surf f64) (local $uAbs f64) (local $altMin f64) (local $altMax f64) (local $altEdge f64)
    (local $lowEnd f64) (local $highStart f64) (local $covAlt f64) (local $shore f64)
    (local $spAlt f64) (local $wet f64) (local $aff f64) (local $snowL f64) (local $bestM f64)
    (local $baseCov f64) (local $baseProb f64) (local $s1 i32) (local $mode i32)
    (local.set $mode (i32.load (i32.const 2112)))
    (local.set $k (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $k) (local.get $n))
        (then
          (block $next
            (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
            (local.set $idx (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $k) (i32.const 2)))))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $spPtr (i32.add (i32.const 64) (i32.shl (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $idx) (i32.const 2)))) (i32.const 6))))

            (local.set $h (f64.load (i32.add (i32.const 262144) (local.get $k8))))
            (if (local.get $mode)
              (then (local.set $surf (f64.const nan)))
              (else
                (local.set $surf (f64.load (i32.add (i32.const 139264) (local.get $k8))))
                (br_if $next (f64.lt (local.get $h) (local.get $surf)))))

            (local.set $altMin (f64.load offset=0 (local.get $spPtr)))
            (local.set $altMax (f64.load offset=8 (local.get $spPtr)))
            (br_if $next (f64.le (local.get $h) (f64.load (i32.const 0))))
            (br_if $next (f64.lt (local.get $h) (local.get $altMin)))
            (br_if $next (f64.gt (local.get $h) (local.get $altMax)))

            (local.set $covAlt (call $inv_ss (f64.const 1400.0) (f64.const 2100.0) (local.get $h)))
            (br_if $next (f64.le (local.get $covAlt) (f64.const 0.0)))
            (local.set $shore (if (result f64) (f64.ge (local.get $h) (f64.const 6.0))
              (then (f64.const 1.0)) (else (f64.add (f64.const 0.55) (f64.mul (f64.const 0.45) (call $ss (f64.const 0.0) (f64.const 6.0) (local.get $h)))))))

            (local.set $spAlt (f64.const 1.0))
            (local.set $altEdge (f64.load offset=16 (local.get $spPtr)))
            (if (f64.gt (local.get $altEdge) (f64.const 0.0))
              (then
                (local.set $lowEnd (f64.add (local.get $altMin) (local.get $altEdge)))
                (local.set $highStart (f64.sub (local.get $altMax) (local.get $altEdge)))
                (if (i32.or (f64.lt (local.get $h) (local.get $lowEnd)) (f64.gt (local.get $h) (local.get $highStart)))
                  (then
                    (local.set $spAlt (f64.mul
                      (if (result f64) (f64.lt (local.get $h) (local.get $lowEnd)) (then (call $ss (local.get $altMin) (local.get $lowEnd) (local.get $h))) (else (f64.const 1.0)))
                      (call $inv_ss (local.get $highStart) (local.get $altMax) (local.get $h))))))))

            (local.set $wet (f64.sub
              (if (result f64) (f64.lt (local.get $h) (f64.const 60.0)) (then (f64.mul (f64.sub (f64.const 1.0) (call $ss (f64.const 0.0) (f64.const 60.0) (local.get $h))) (f64.const 0.9))) (else (f64.const 0.0)))
              (if (result f64) (f64.gt (local.get $h) (f64.const 350.0)) (then (f64.mul (call $ss (f64.const 350.0) (f64.const 1400.0) (local.get $h)) (f64.const 0.85))) (else (f64.const 0.0)))))
            (local.set $aff (f64.add (f64.const 0.65) (f64.mul (f64.const 0.55)
              (call $clamp (f64.sub (f64.const 1.0) (f64.mul (f64.abs (f64.sub (local.get $wet) (f64.load offset=24 (local.get $spPtr)))) (f64.const 0.5))) (f64.const 0.0) (f64.const 1.0)))))

            (local.set $uAbs (f64.load (i32.add (i32.const 106496) (local.get $k8))))
            (local.set $snowL (if (result f64) (i32.and (f64.ge (local.get $h) (f64.const 650.0)) (f64.gt (local.get $uAbs) (f64.const 0.75)))
              (then (f64.sub (f64.const 1100.0) (f64.mul (f64.const 450.0) (call $ss (f64.const 0.75) (f64.const 1.0) (local.get $uAbs)))))
              (else (f64.const 1100.0))))
            (local.set $bestM (call $max_mat (i32.load offset=48 (local.get $spPtr)) (local.get $h) (local.get $snowL)))
            (br_if $next (f64.le (local.get $bestM) (f64.const 0.0)))

            (local.set $baseCov (f64.mul (f64.mul (f64.load (i32.add (i32.const 53248) (local.get $idx8))) (local.get $covAlt)) (local.get $shore)))
            (local.set $baseProb (f64.mul (f64.mul (f64.load (i32.add (i32.const 36864) (local.get $idx8))) (local.get $spAlt)) (local.get $aff)))
            (br_if $next (f64.ge (f64.load (i32.add (i32.const 20480) (local.get $idx8)))
                                 (f64.mul (local.get $baseProb) (f64.min (f64.const 1.0) (f64.mul (local.get $baseCov) (local.get $bestM))))))

            (f64.store (i32.add (i32.const 122880) (local.get $k8)) (local.get $h))
            (f64.store (i32.add (i32.const 139264) (local.get $k8)) (local.get $surf))
            (f64.store (i32.add (i32.const 155648) (local.get $k8)) (local.get $baseCov))
            (f64.store (i32.add (i32.const 172032) (local.get $k8)) (local.get $baseProb))
            (f64.store (i32.add (i32.const 188416) (local.get $k8)) (local.get $snowL))
            (f64.store (i32.add (i32.const 204800) (local.get $k8)) (local.get $bestM))
            (i32.store (i32.add (i32.const 237568) (i32.shl (local.get $s1) (i32.const 2))) (local.get $k))
            (local.set $s1 (i32.add (local.get $s1) (i32.const 1))))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $lp))))
    (local.get $s1))

  (func (export "filter_dx") (param $s1 i32) (result i32)
    (local $j i32) (local $k i32) (local $k8 i32) (local $idx i32) (local $idx8 i32) (local $spPtr i32)
    (local $pOff i32) (local $dhds f64) (local $absD f64) (local $sMax f64) (local $sMax085 f64) (local $h f64)
    (local $covUB f64) (local $spUB f64) (local $matUB f64) (local $mask i32) (local $s2 i32)
    (local $pv v128) (local $dm v128)
    (local.set $j (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $j) (local.get $s1))
        (then
          (block $next
            (local.set $k (i32.load (i32.add (i32.const 237568) (i32.shl (local.get $j) (i32.const 2)))))
            (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
            (local.set $idx (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $k) (i32.const 2)))))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $spPtr (i32.add (i32.const 64) (i32.shl (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $idx) (i32.const 2)))) (i32.const 6))))

            (local.set $pOff (i32.add (i32.const 262144) (i32.shl (local.get $j) (i32.const 4))))
            (local.set $dhds (f64.mul (f64.sub (f64.load offset=0 (local.get $pOff)) (f64.load offset=8 (local.get $pOff))) (f64.const 0.5)))
            (local.set $absD (f64.abs (local.get $dhds)))
            (local.set $sMax (f64.load offset=32 (local.get $spPtr)))
            (br_if $next (f64.gt (local.get $absD) (local.get $sMax)))

            (local.set $h (f64.load (i32.add (i32.const 122880) (local.get $k8))))
            (if (i32.or (f64.gt (local.get $absD) (f64.const 0.35)) (f64.gt (local.get $sMax) (f64.const 0.0)))
              (then
                (local.set $covUB (call $inv_ss (f64.const 0.45) (f64.const 1.15) (local.get $absD)))
                (local.set $sMax085 (f64.load offset=40 (local.get $spPtr)))
                (local.set $spUB (call $inv_ss (local.get $sMax085) (local.get $sMax) (local.get $absD)))
                (local.set $matUB (f64.load (i32.add (i32.const 204800) (local.get $k8))))
                (local.set $mask (i32.load offset=48 (local.get $spPtr)))
                (if (f64.ge (local.get $absD) (f64.const 0.55))
                  (then
                    (local.set $matUB (f64.const 0.0))
                    (if (i32.and (f64.ge (local.get $h) (f64.load (i32.add (i32.const 188416) (local.get $k8)))) (i32.and (local.get $mask) (i32.const 1)))
                      (then (local.set $matUB (f64.max (local.get $matUB) (f64.load (i32.const 16))))))
                    (if (i32.and (local.get $mask) (i32.const 2))
                      (then (local.set $matUB (f64.max (local.get $matUB) (f64.load (i32.const 24)))))))
                  (else
                    (if (i32.and (i32.and (f64.ge (local.get $absD) (f64.const 0.35)) (f64.le (local.get $h) (f64.const 18.0)))
                                 (f64.eq (local.get $matUB) (f64.load (i32.const 32))))
                      (then
                        (local.set $matUB (if (result f64) (i32.and (local.get $mask) (i32.const 2)) (then (f64.load (i32.const 24))) (else (f64.const 0.0))))
                        (if (i32.and (local.get $mask) (i32.const 8))
                          (then (local.set $matUB (f64.max (local.get $matUB) (f64.load (i32.const 40))))))))))
                (br_if $next
                  (f64.ge (f64.load (i32.add (i32.const 20480) (local.get $idx8)))
                    (f64.mul
                      (f64.mul (f64.load (i32.add (i32.const 172032) (local.get $k8)))
                               (f64.min (f64.const 1.0) (f64.mul (f64.mul (f64.load (i32.add (i32.const 155648) (local.get $k8))) (local.get $matUB)) (local.get $covUB))))
                      (local.get $spUB))))))

            (f64.store (i32.add (i32.const 221184) (local.get $k8)) (local.get $dhds))
            (f64.store (i32.add (i32.const 491520) (local.get $k8))
              (f64.max (f64.const 0.0)
                (f64.sub (local.get $h) (f64.mul (f64.add (f64.load offset=0 (local.get $pOff)) (f64.load offset=8 (local.get $pOff))) (f64.const 0.5)))))
            (i32.store (i32.add (i32.const 245760) (i32.shl (local.get $s2) (i32.const 2))) (local.get $k))
            (local.set $s2 (i32.add (local.get $s2) (i32.const 1))))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $lp))))
    (local.get $s2))

  (func $is_less_acc (param $ka i32) (param $kb i32) (result i32)
    (local $ia i32) (local $ib i32) (local $ra i32) (local $rb i32) (local $sa i32) (local $sb i32)
    (local.set $ia (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $ka) (i32.const 2)))))
    (local.set $ib (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $kb) (i32.const 2)))))
    (local.set $ra (i32.load (i32.add (i32.const 77824) (i32.shl (local.get $ia) (i32.const 2)))))
    (local.set $rb (i32.load (i32.add (i32.const 77824) (i32.shl (local.get $ib) (i32.const 2)))))
    (if (i32.ne (local.get $ra) (local.get $rb)) (then (return (i32.lt_u (local.get $ra) (local.get $rb)))))
    (local.set $sa (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $ia) (i32.const 2)))))
    (local.set $sb (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $ib) (i32.const 2)))))
    (if (i32.ne (local.get $sa) (local.get $sb)) (then (return (i32.lt_s (local.get $sa) (local.get $sb)))))
    (i32.lt_u (i32.load16_u (i32.add (i32.const 86016) (i32.shl (local.get $ia) (i32.const 1))))
              (i32.load16_u (i32.add (i32.const 86016) (i32.shl (local.get $ib) (i32.const 1))))))

  (func $sort_acc (param $lo i32) (param $hi i32)
    (local $mid i32) (local $i i32) (local $j i32) (local $piv i32) (local $key i32) (local $cur i32)
    (loop $tail
      (if (i32.gt_s (i32.sub (local.get $hi) (local.get $lo)) (i32.const 12))
        (then
          (local.set $mid (i32.shr_s (i32.add (local.get $lo) (local.get $hi)) (i32.const 1)))
          (local.set $piv (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $mid) (i32.const 2)))))
          (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $mid) (i32.const 2)))
            (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $hi) (i32.const 2)))))
          (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $hi) (i32.const 2))) (local.get $piv))
          (local.set $i (local.get $lo))
          (local.set $j (local.get $lo))
          (loop $part
            (if (i32.lt_s (local.get $j) (local.get $hi))
              (then
                (local.set $cur (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $j) (i32.const 2)))))
                (if (call $is_less_acc (local.get $cur) (local.get $piv))
                  (then
                    (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $j) (i32.const 2)))
                      (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $i) (i32.const 2)))))
                    (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $i) (i32.const 2))) (local.get $cur))
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))))
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $part))))
          (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $hi) (i32.const 2)))
            (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $i) (i32.const 2)))))
          (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $i) (i32.const 2))) (local.get $piv))
          (if (i32.lt_s (i32.sub (local.get $i) (local.get $lo)) (i32.sub (local.get $hi) (local.get $i)))
            (then (call $sort_acc (local.get $lo) (i32.sub (local.get $i) (i32.const 1))) (local.set $lo (i32.add (local.get $i) (i32.const 1))))
            (else (call $sort_acc (i32.add (local.get $i) (i32.const 1)) (local.get $hi)) (local.set $hi (i32.sub (local.get $i) (i32.const 1)))))
          (br $tail))))
    (local.set $i (i32.add (local.get $lo) (i32.const 1)))
    (loop $ins
      (if (i32.le_s (local.get $i) (local.get $hi))
        (then
          (local.set $key (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $i) (i32.const 2)))))
          (local.set $j (i32.sub (local.get $i) (i32.const 1)))
          (loop $sh
            (if (i32.ge_s (local.get $j) (local.get $lo))
              (then
                (local.set $cur (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $j) (i32.const 2)))))
                (if (call $is_less_acc (local.get $key) (local.get $cur))
                  (then
                    (i32.store (i32.add (i32.const 253952) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2))) (local.get $cur))
                    (local.set $j (i32.sub (local.get $j) (i32.const 1)))
                    (br $sh))))))
          (i32.store (i32.add (i32.const 253952) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2))) (local.get $key))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $ins)))))

  (func (export "filter_dy_and_emit") (param $s2 i32) (param $cap i32) (result i32)
    (local $m i32) (local $k i32) (local $k8 i32) (local $idx i32) (local $idx8 i32) (local $spPtr i32)
    (local $pOff i32) (local $dhds f64) (local $dhdu f64) (local $slope f64) (local $sMax f64) (local $sMax085 f64)
    (local $h f64) (local $foundBand f64) (local $snowL f64) (local $matBit i32) (local $matF f64)
    (local $covS f64) (local $cov f64) (local $spS f64) (local $nAcc i32)
    (local $accCnt i32) (local $cell i32) (local $ex i32) (local $ds f64) (local $du f64)
    (local $dds f64) (local $ddu f64) (local $blocked i32) (local $spIdx i32)
    (local $cellLo i32) (local $cellU i32) (local $cellHi i32) (local $attrSeed i32)
    (local $h1 i32) (local $h2 i32) (local $ob i32)
    (local $pv v128) (local $dm v128) (local $dsdu v128) (local $hv v128) (local $yt v128) (local $v0 v128) (local $v1 v128)
    (local $diff v128) (local $scale f64)

    (local.set $foundBand (f64.load (i32.const 8)))
    (local.set $m (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $m) (local.get $s2))
        (then
          (block $next
            (local.set $k (i32.load (i32.add (i32.const 245760) (i32.shl (local.get $m) (i32.const 2)))))
            (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
            (local.set $idx (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $k) (i32.const 2)))))
            (local.set $idx8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $spPtr (i32.add (i32.const 64) (i32.shl (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $idx) (i32.const 2)))) (i32.const 6))))

            (local.set $dhds (f64.load (i32.add (i32.const 221184) (local.get $k8))))
            (local.set $pOff (i32.add (i32.const 262144) (i32.shl (local.get $m) (i32.const 4))))
            (local.set $dhdu (f64.mul (f64.sub (f64.load offset=0 (local.get $pOff)) (f64.load offset=8 (local.get $pOff))) (f64.const 0.5)))
            (local.set $slope (f64.sqrt (f64.add (f64.mul (local.get $dhds) (local.get $dhds)) (f64.mul (local.get $dhdu) (local.get $dhdu)))))
            (local.set $sMax (f64.load offset=32 (local.get $spPtr)))
            (br_if $next (f64.gt (local.get $slope) (local.get $sMax)))

            (local.set $h (f64.load (i32.add (i32.const 122880) (local.get $k8))))
            (br_if $next (i32.or (f64.le (local.get $h) (f64.load (i32.const 0))) (f64.lt (local.get $h) (f64.load (i32.add (i32.const 139264) (local.get $k8))))))
            (if (i32.and (i32.and (f64.gt (local.get $foundBand) (f64.const 0.0)) (f64.le (local.get $h) (local.get $foundBand)))
                         (i32.or (f64.lt (local.get $slope) (f64.const 0.05)) (f64.gt (local.get $slope) (f64.const 1.4))))
              (then (br $next)))
            (local.set $snowL (f64.sub (f64.const 1100.0) (f64.mul (f64.const 450.0) (call $ss (f64.const 0.75) (f64.const 1.0) (f64.load (i32.add (i32.const 106496) (local.get $k8)))))))
            (if (i32.and (f64.ge (local.get $h) (local.get $snowL)) (f64.lt (local.get $slope) (f64.const 1.15)))
              (then (local.set $matBit (i32.const 1)) (local.set $matF (f64.load (i32.const 16))))
              (else
                (if (i32.or (f64.ge (local.get $slope) (f64.const 0.55)) (f64.ge (local.get $h) (f64.const 700.0)))
                  (then (local.set $matBit (i32.const 2)) (local.set $matF (f64.load (i32.const 24))))
                  (else
                    (if (i32.and (f64.le (local.get $h) (f64.const 18.0)) (f64.lt (local.get $slope) (f64.const 0.35)))
                      (then (local.set $matBit (i32.const 4)) (local.set $matF (f64.load (i32.const 32))))
                      (else (local.set $matBit (i32.const 8)) (local.set $matF (f64.load (i32.const 40)))))))))
            (br_if $next (i32.eqz (i32.and (i32.load offset=48 (local.get $spPtr)) (local.get $matBit))))

            (local.set $covS (call $inv_ss (f64.const 0.45) (f64.const 1.15) (local.get $slope)))
            (local.set $cov (call $clamp (f64.mul (f64.mul (f64.load (i32.add (i32.const 155648) (local.get $k8))) (local.get $matF)) (local.get $covS)) (f64.const 0.0) (f64.const 1.0)))
            (br_if $next (f64.le (local.get $cov) (f64.const 0.0)))
            (local.set $sMax085 (f64.load offset=40 (local.get $spPtr)))
            (local.set $spS (call $inv_ss (local.get $sMax085) (local.get $sMax) (local.get $slope)))
            (br_if $next (f64.ge (f64.load (i32.add (i32.const 20480) (local.get $idx8)))
                                 (f64.mul (f64.mul (f64.load (i32.add (i32.const 172032) (local.get $k8))) (local.get $cov)) (local.get $spS))))

            ;; Slope + convex-ridge embed (#5432), matching applySlopeRidgeEmbed 0-ULP.
            (f64.store (i32.add (i32.const 122880) (local.get $k8))
              (f64.sub (local.get $h)
                (f64.min
                  (f64.min (f64.const 0.75)
                    (f64.add
                      (f64.min (f64.const 0.45) (f64.max (f64.const 0.0) (f64.mul (f64.sub (local.get $slope) (f64.const 0.15)) (f64.const 0.45))))
                      (f64.min (f64.const 0.55) (f64.max (f64.const 0.0)
                        (f64.mul
                          (f64.sub
                            (f64.mul
                              (f64.add
                                (f64.load (i32.add (i32.const 491520) (local.get $k8)))
                                (f64.max (f64.const 0.0) (f64.sub (local.get $h) (f64.mul (f64.add (f64.load offset=0 (local.get $pOff)) (f64.load offset=8 (local.get $pOff))) (f64.const 0.5)))))
                              (f64.const 0.5))
                            (f64.const 0.05))
                          (f64.const 0.85))))))
                  (f64.max (f64.const 0.0) (f64.mul (f64.sub (local.get $h) (f64.load (i32.const 0))) (f64.const 0.5))))))

            (i32.store (i32.add (i32.const 253952) (i32.shl (local.get $nAcc) (i32.const 2))) (local.get $k))
            (local.set $nAcc (i32.add (local.get $nAcc) (i32.const 1))))
          (local.set $m (i32.add (local.get $m) (i32.const 1)))
          (br $lp))))

    (if (i32.gt_s (local.get $nAcc) (i32.const 1)) (then (call $sort_acc (i32.const 0) (i32.sub (local.get $nAcc) (i32.const 1)))))

    (local.set $accCnt (i32.load (i32.const 2124)))
    (local.set $cellHi (i32.load (i32.const 2116)))
    (local.set $m (i32.const 0))
    (loop $em
      (if (i32.and (i32.lt_u (local.get $m) (local.get $nAcc)) (i32.lt_s (local.get $accCnt) (local.get $cap)))
        (then
          (local.set $k (i32.load (i32.add (i32.const 253952) (i32.shl (local.get $m) (i32.const 2)))))
          (local.set $idx (i32.load (i32.add (i32.const 98304) (i32.shl (local.get $k) (i32.const 2)))))
          (local.set $cell (i32.load16_u (i32.add (i32.const 86016) (i32.shl (local.get $idx) (i32.const 1)))))
          (local.set $ds (f64.promote_f32 (f32.load (i32.add (i32.const 4096) (i32.shl (local.get $idx) (i32.const 2))))))
          (local.set $du (f64.promote_f32 (f32.load (i32.add (i32.const 12288) (i32.shl (local.get $idx) (i32.const 2))))))
          (local.set $dsdu (f64x2.replace_lane 1 (f64x2.splat (local.get $ds)) (local.get $du)))
          (local.set $blocked (i32.const 0))
          (local.set $ex (i32.load (i32.add (i32.const 294912) (i32.shl (local.get $cell) (i32.const 2)))))
          (loop $chk
            (if (i32.ne (local.get $ex) (i32.const -1))
              (then
                (local.set $dds (f64.sub (local.get $ds) (f64.promote_f32 (f32.load (i32.add (i32.const 311296) (i32.shl (local.get $ex) (i32.const 2)))))))
                (local.set $ddu (f64.sub (local.get $du) (f64.promote_f32 (f32.load (i32.add (i32.const 327680) (i32.shl (local.get $ex) (i32.const 2)))))))
                (if (f64.lt (f64.add (f64.mul (local.get $dds) (local.get $dds)) (f64.mul (local.get $ddu) (local.get $ddu))) (f64.const 0.25))
                  (then (local.set $blocked (i32.const 1)))
                  (else (local.set $ex (i32.load (i32.add (i32.const 344064) (i32.shl (local.get $ex) (i32.const 2))))) (br $chk))))))
          (if (i32.eqz (local.get $blocked))
            (then
              (local.set $spIdx (i32.load (i32.add (i32.const 69632) (i32.shl (local.get $idx) (i32.const 2)))))
              (local.set $attrSeed (i32.load offset=52 (i32.add (i32.const 64) (i32.shl (local.get $spIdx) (i32.const 6)))))
              (if (i32.ne (local.get $cellHi) (i32.const 0))
                (then (local.set $attrSeed (i32.xor (local.get $attrSeed) (i32.mul (local.get $cellHi) (i32.const 0x85ebca6b))))))
              (local.set $cellLo (i32.load (i32.add (i32.const 90112) (i32.shl (local.get $idx) (i32.const 2)))))
              (local.set $cellU (i32.add (i32.load (i32.const 2120)) (i32.shr_u (local.get $cell) (i32.const 6))))
              (local.set $hv (call $hash2_pair (local.get $attrSeed) (i32.xor (local.get $attrSeed) (i32.const 0x9e3779b9)) (local.get $cellLo) (local.get $cellU)))
              (local.set $h1 (i32x4.extract_lane 0 (local.get $hv)))
              (local.set $h2 (i32x4.extract_lane 1 (local.get $hv)))

              (f32.store (i32.add (i32.const 311296) (i32.shl (local.get $accCnt) (i32.const 2))) (f32.demote_f64 (local.get $ds)))
              (f32.store (i32.add (i32.const 327680) (i32.shl (local.get $accCnt) (i32.const 2))) (f32.demote_f64 (local.get $du)))
              (i32.store (i32.add (i32.const 344064) (i32.shl (local.get $accCnt) (i32.const 2)))
                (i32.load (i32.add (i32.const 294912) (i32.shl (local.get $cell) (i32.const 2)))))
              (i32.store (i32.add (i32.const 294912) (i32.shl (local.get $cell) (i32.const 2))) (local.get $accCnt))

              (local.set $yt
                (f64x2.mul
                  (f64x2.mul
                    (f64x2.convert_low_i32x4_u (v128.and (local.get $hv) (i32x4.splat (i32.const 0xffff))))
                    (f64x2.splat (f64.const 0.0000152587890625)))
                  (v128.const f64x2 6.283185307179586 1.0)))
              (local.set $scale (f64.add (f64.const 0.75) (f64.mul (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $h1) (i32.const 16))) (f64.const 0.0000152587890625)) (f64.const 0.5))))
              (local.set $v0 (f32x4.demote_f64x2_zero (local.get $dsdu)))
              (local.set $v1 (f32x4.demote_f64x2_zero (f64x2.replace_lane 1 (f64x2.splat (f64.load (i32.add (i32.const 122880) (i32.shl (local.get $k) (i32.const 3))))) (f64x2.extract_lane 0 (local.get $yt)))))

              (local.set $ob (i32.add (i32.const 360448) (i32.shl (local.get $accCnt) (i32.const 5))))
              (v128.store offset=0 (local.get $ob) (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $v0) (local.get $v1)))
              (v128.store offset=16 (local.get $ob)
                (f32x4.replace_lane 3
                  (f32x4.replace_lane 2
                    (f32x4.replace_lane 1
                      (f32x4.splat (f32.demote_f64 (local.get $scale)))
                      (f32.convert_i32_s (local.get $spIdx)))
                    (f32.convert_i32_u (i32.and (i32.shr_u (local.get $h2) (i32.const 30)) (i32.const 3))))
                  (f32.demote_f64 (f64x2.extract_lane 1 (local.get $yt)))))
              (local.set $accCnt (i32.add (local.get $accCnt) (i32.const 1)))))
          (local.set $m (i32.add (local.get $m) (i32.const 1)))
          (br $em))))
    (i32.store (i32.const 2124) (local.get $accCnt))
    (local.get $accCnt))
)

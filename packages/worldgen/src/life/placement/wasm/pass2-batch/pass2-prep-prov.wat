;; Hand-written zero-import WebAssembly Pass-2 spatial sorter, coordinate generator, and
;; active-Voronoi province blender (`Refs #1203`, `packages/worldgen/src/life/placement/`).
;;
;; Bit-exact (0-ULP IEEE-754 f64) parity with `density.ts` (`evalActiveProvinceInto`,
;; `evalBuilderRowTerms`, `evalRimScale`):
;; - `prepare_center(n)`: 4,096-cell spatial counting sort + center coords + province blend.
;; - `prepare_dx(s1)`: emits `2*s1` interleaved `(s+1, s-1)` coords + provinces (reusing
;;   single-province interior promotion with 0 Voronoi math).
;; - `prepare_dy(s2)`: emits `2*s2` interleaved `(u+1, u-1)` coords + phases + rim + provinces.
;; - Strictly <= 4,096 bytes, 0 imports, static 14-page linear memory (0 `memory.grow`).
;;
;; Memory layout (16 pages = 1,048,576 bytes, CHUNK_CAP = 2,048, MAX_PTS = 4,096):
;;   0       ..    127 : RING_CFG (invHalfW=0, invTiles0=8, tiles0=16, localPer=24,
;;                       builderPer=32, provPer=40, builderSkew=48, builderBandPhase=56)
;;   128     ..    895 : ACTIVE_SITES[16] x 48 B (sx, sy, amp, ridgeW, terraceStepM, styleIdx:i32)
;;   896     ..   1023 : TILE_CFG (baseTs0=896, uTileMin=904, activeCenterX=912, stencilMargin=920,
;;                       singleAmp=928, singleRidgeW=936, singleTerraceStep=944,
;;                       singleStyle:i32=952, activeCount:i32=956, activeWrap:i32=960,
;;                       lastNRidged:i32=964, lastAnyTerrace:i32=968)
;;   1024    ..   1151 : SCR_D2[16] (f64)
;;   4096    ..  12287 : CAND_DS[2048] (f32)
;;   12288   ..  20479 : CAND_DU[2048] (f32)
;;   20480   ..  24575 : CAND_CELL[2048] (u16)
;;   24576   ..  32767 : SPATIAL_ORD[2048] (i32)
;;   32768   ..  49151 : CELL_COUNT[4096] (i32)
;;   49152   ..  57343 : SURV_IN[2048] (i32)          (SURV1 for dx, SURV2 for dy)
;;   57344   ..  73727 : S_NTS0[2048] (f64)
;;   73728   ..  90111 : S_NS[2048] (f64)
;;   90112   .. 106495 : S_U[2048] (f64)
;;   106496  .. 122879 : S_SABS[2048] (f64)
;;   122880  .. 139263 : S_SNORM[2048] (f64)
;;   139264  .. 155647 : S_UNORM[2048] (f64)
;;   155648  .. 172031 : S_ROW_RIM[2048] (f64)
;;   172032  .. 188415 : S_CENTER_XL[2048] (f64)
;;   188416  .. 204799 : S_CENTER_XB[2048] (f64)
;;   204800  .. 221183 : S_ROW_BANDS[2048] (f64)      (written by JS after center dcos for dx reuse)
;;   221184  .. 229375 : S_STENCIL_SINGLE[2048] (i32)
;;   229376  .. 262143 : PT_XL[4096] (f64)
;;   262144  .. 294911 : PT_YL[4096] (f64)
;;   294912  .. 327679 : PT_XB[4096] (f64)
;;   327680  .. 360447 : PT_YB[4096] (f64)
;;   360448  .. 393215 : PT_PHASE[4096] (f64)
;;   393216  .. 425983 : PT_BANDS[4096] (f64)         (filled for dx from S_ROW_BANDS)
;;   425984  .. 458751 : PT_RIM[4096] (f64)
;;   458752  .. 491519 : PT_AMP[4096] (f64)
;;   491520  .. 524287 : PT_RIDGEW[4096] (f64)
;;   524288  .. 557055 : PT_SABS[4096] (f64)
;;   557056  .. 589823 : PT_U[4096] (f64)
;;   589824  .. 593919 : PT_TER_FLAG[4096] (u8)
;;   593920  .. 598015 : PT_TER_COUNT[4096] (u8)
;;   598016  .. 614399 : PT_RIDGED_IDX[4096] (i32)
;;   614400  .. 745471 : PT_TER_W[4096 * 4] (f64)
;;   745472  .. 876543 : PT_TER_STEP[4096 * 4] (f64)
;;   876544  .. 892927 : S_UABS[2048] (f64)

(module
  (memory (export "mem") 14 14)

  (func $rim_scale2 (param $uAbs2 v128) (result v128)
    (local $t2 v128) (local $one2 v128) (local $hiMask v128) (local $loMask v128)
    (local.set $one2 (v128.const f64x2 1.0 1.0))
    (local.set $loMask (f64x2.le (local.get $uAbs2) (v128.const f64x2 0.78 0.78)))
    (local.set $hiMask (v128.or (f64x2.ne (local.get $uAbs2) (local.get $uAbs2)) (f64x2.eq (local.get $uAbs2) (v128.const f64x2 inf inf))))
    (local.set $t2 (f64x2.min (local.get $one2) (f64x2.div (f64x2.sub (local.get $uAbs2) (v128.const f64x2 0.78 0.78)) (v128.const f64x2 0.22 0.22))))
    (local.set $t2 (f64x2.mul (f64x2.mul (local.get $t2) (local.get $t2)) (f64x2.sub (v128.const f64x2 3.0 3.0) (f64x2.mul (v128.const f64x2 2.0 2.0) (local.get $t2)))))
    (local.set $t2 (f64x2.mul (local.get $t2) (local.get $t2)))
    (v128.bitselect (local.get $one2) (v128.andnot (local.get $t2) (local.get $loMask)) (local.get $hiMask)))

  (func $rim_scale (param $uAbs f64) (result f64)
    (f64x2.extract_lane 0 (call $rim_scale2 (f64x2.splat (local.get $uAbs)))))

  (func $record_pt_prov (param $m i32) (param $amp f64) (param $ridge f64) (param $step f64)
    (local $m8 i32) (local $tb i32) (local $ri i32)
    (local.set $m8 (i32.shl (local.get $m) (i32.const 3)))
    (f64.store (i32.add (i32.const 458752) (local.get $m8)) (local.get $amp))
    (f64.store (i32.add (i32.const 491520) (local.get $m8)) (local.get $ridge))
    (if (f64.gt (local.get $step) (f64.const 0.0))
      (then
        (local.set $tb (i32.shl (local.get $m) (i32.const 5)))
        (i32.store8 (i32.add (i32.const 589824) (local.get $m)) (i32.const 1))
        (i32.store8 (i32.add (i32.const 593920) (local.get $m)) (i32.const 1))
        (f64.store (i32.add (i32.const 614400) (local.get $tb)) (f64.const 1.0))
        (f64.store (i32.add (i32.const 745472) (local.get $tb)) (local.get $step))
        (i32.store (i32.const 968) (i32.const 1)))
      (else
        (i32.store8 (i32.add (i32.const 589824) (local.get $m)) (i32.const 0))
        (i32.store8 (i32.add (i32.const 593920) (local.get $m)) (i32.const 0))))
    (if (f64.gt (local.get $ridge) (f64.const 0.0))
      (then
        (local.set $ri (i32.load (i32.const 964)))
        (i32.store (i32.add (i32.const 598016) (i32.shl (local.get $ri) (i32.const 2))) (local.get $m))
        (i32.store (i32.const 964) (i32.add (local.get $ri) (i32.const 1))))))

  (func $set_single_prov_pt (param $m i32) (param $siteIdx i32)
    (local $sb i32)
    (if (i32.lt_s (local.get $siteIdx) (i32.const 0))
      (then
        (call $record_pt_prov (local.get $m) (f64.load (i32.const 928)) (f64.load (i32.const 936)) (f64.load (i32.const 944))))
      (else
        (local.set $sb (i32.add (i32.const 128) (i32.mul (local.get $siteIdx) (i32.const 48))))
        (call $record_pt_prov (local.get $m)
          (f64.load offset=16 (local.get $sb)) (f64.load offset=24 (local.get $sb)) (f64.load offset=32 (local.get $sb))))))

  (func $eval_prov_pt (param $m i32) (param $xP f64) (param $yP f64) (param $checkStencil i32) (result i32)
    (local $n i32) (local $i i32) (local $sb i32) (local $bestK i32)
    (local $d2Min f64) (local $d2Sec f64) (local $d2 f64)
    (local $pt2 v128) (local $sq2 v128)
    (local $dMin f64) (local $dMax f64) (local $d2Max f64) (local $dSt f64)
    (local $sumW f64) (local $invSumW f64) (local $amp f64) (local $ridge f64)
    (local $d f64) (local $diff f64) (local $t f64) (local $w f64) (local $step f64)
    (local $m8 i32) (local $terCnt i32) (local $terBase i32) (local $halfP f64) (local $cx f64) (local $ri i32)

    (if (i32.load (i32.const 960))
      (then
        (local.set $halfP (f64.mul (f64.load (i32.const 40)) (f64.const 0.5)))
        (local.set $cx (f64.load (i32.const 912)))
        (if (f64.gt (f64.sub (local.get $xP) (local.get $cx)) (local.get $halfP))
          (then (local.set $xP (f64.sub (local.get $xP) (f64.load (i32.const 40)))))
          (else
            (if (f64.lt (f64.sub (local.get $xP) (local.get $cx)) (f64.neg (local.get $halfP)))
              (then (local.set $xP (f64.add (local.get $xP) (f64.load (i32.const 40))))))))))

    (local.set $pt2 (f64x2.replace_lane 1 (f64x2.splat (local.get $xP)) (local.get $yP)))
    (local.set $n (i32.load (i32.const 956)))
    (local.set $d2Min (f64.const inf))
    (local.set $d2Sec (f64.const inf))

    (local.set $i (i32.const 0))
    (loop $lp1
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (local.set $sb (i32.add (i32.const 128) (i32.mul (local.get $i) (i32.const 48))))
          (local.set $sq2 (f64x2.sub (local.get $pt2) (v128.load offset=0 (local.get $sb))))
          (local.set $sq2 (f64x2.mul (local.get $sq2) (local.get $sq2)))
          (local.set $d2 (f64.add (f64x2.extract_lane 0 (local.get $sq2)) (f64x2.extract_lane 1 (local.get $sq2))))
          (f64.store (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3))) (local.get $d2))
          (if (f64.lt (local.get $d2) (local.get $d2Min))
            (then
              (local.set $d2Sec (local.get $d2Min))
              (local.set $d2Min (local.get $d2))
              (local.set $bestK (local.get $i)))
            (else
              (if (f64.lt (local.get $d2) (local.get $d2Sec))
                (then (local.set $d2Sec (local.get $d2))))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp1))))

    (local.set $dMin (f64.sqrt (local.get $d2Min)))
    (local.set $dMax (f64.add (local.get $dMin) (f64.const 0.18)))
    (local.set $d2Max (f64.mul (local.get $dMax) (local.get $dMax)))

    (if (f64.ge (local.get $d2Sec) (local.get $d2Max))
      (then
        (call $set_single_prov_pt (local.get $m) (local.get $bestK))
        (if (local.get $checkStencil)
          (then
            (local.set $dSt (f64.add (local.get $dMax) (f64.load (i32.const 920))))
            (if (f64.ge (local.get $d2Sec) (f64.mul (local.get $dSt) (local.get $dSt)))
              (then (return (local.get $bestK))))))
        (return (i32.const -1))))

    (local.set $i (i32.const 0))
    (loop $lp2
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (local.set $d2 (f64.load (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3)))))
          (local.set $w (f64.const 0.0))
          (if (f64.lt (local.get $d2) (local.get $d2Max))
            (then
              (local.set $d (if (result f64) (i32.eq (local.get $i) (local.get $bestK))
                (then (local.get $dMin)) (else (f64.sqrt (local.get $d2)))))
              (local.set $diff (f64.sub (local.get $d) (local.get $dMin)))
              (if (f64.lt (local.get $diff) (f64.const 0.18))
                (then
                  (local.set $t (f64.sub (f64.const 1.0) (f64.mul (local.get $diff) (f64.div (f64.const 1.0) (f64.const 0.18)))))
                  (local.set $w (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))
                  (local.set $sumW (f64.add (local.get $sumW) (local.get $w)))))))
          (f64.store (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3))) (local.get $w))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp2))))

    (local.set $invSumW (f64.div (f64.const 1.0) (local.get $sumW)))
    (local.set $terBase (i32.shl (local.get $m) (i32.const 5)))
    (local.set $i (i32.const 0))
    (loop $lp3
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (local.set $w (f64.load (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3)))))
          (if (f64.gt (local.get $w) (f64.const 0.0))
            (then
              (local.set $w (f64.mul (local.get $w) (local.get $invSumW)))
              (local.set $sb (i32.add (i32.const 128) (i32.mul (local.get $i) (i32.const 48))))
              (local.set $amp (f64.add (local.get $amp) (f64.mul (local.get $w) (f64.load offset=16 (local.get $sb)))))
              (local.set $ridge (f64.add (local.get $ridge) (f64.mul (local.get $w) (f64.load offset=24 (local.get $sb)))))
              (local.set $step (f64.load offset=32 (local.get $sb)))
              (if (i32.and (f64.gt (local.get $step) (f64.const 0.0)) (i32.lt_u (local.get $terCnt) (i32.const 4)))
                (then
                  (f64.store (i32.add (i32.const 614400) (i32.add (local.get $terBase) (i32.shl (local.get $terCnt) (i32.const 3)))) (local.get $w))
                  (f64.store (i32.add (i32.const 745472) (i32.add (local.get $terBase) (i32.shl (local.get $terCnt) (i32.const 3)))) (local.get $step))
                  (local.set $terCnt (i32.add (local.get $terCnt) (i32.const 1)))))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp3))))

    (local.set $m8 (i32.shl (local.get $m) (i32.const 3)))
    (f64.store (i32.add (i32.const 458752) (local.get $m8)) (local.get $amp))
    (f64.store (i32.add (i32.const 491520) (local.get $m8)) (local.get $ridge))
    (i32.store8 (i32.add (i32.const 589824) (local.get $m)) (i32.gt_u (local.get $terCnt) (i32.const 0)))
    (i32.store8 (i32.add (i32.const 593920) (local.get $m)) (local.get $terCnt))
    (if (i32.gt_u (local.get $terCnt) (i32.const 0)) (then (i32.store (i32.const 968) (i32.const 1))))
    (if (f64.gt (local.get $ridge) (f64.const 0.0))
      (then
        (local.set $ri (i32.load (i32.const 964)))
        (i32.store (i32.add (i32.const 598016) (i32.shl (local.get $ri) (i32.const 2))) (local.get $m))
        (i32.store (i32.const 964) (i32.add (local.get $ri) (i32.const 1)))))
    (i32.const -1))

  (func $morton (param $cell i32) (result i32)
    (local $x i32) (local $y i32)
    (local.set $x (i32.and (local.get $cell) (i32.const 63)))
    (local.set $y (i32.shr_u (local.get $cell) (i32.const 6)))
    (local.set $x (i32.and (i32.or (local.get $x) (i32.shl (local.get $x) (i32.const 4))) (i32.const 0x0f0f)))
    (local.set $x (i32.and (i32.or (local.get $x) (i32.shl (local.get $x) (i32.const 2))) (i32.const 0x3333)))
    (local.set $x (i32.and (i32.or (local.get $x) (i32.shl (local.get $x) (i32.const 1))) (i32.const 0x5555)))
    (local.set $y (i32.and (i32.or (local.get $y) (i32.shl (local.get $y) (i32.const 4))) (i32.const 0x0f0f)))
    (local.set $y (i32.and (i32.or (local.get $y) (i32.shl (local.get $y) (i32.const 2))) (i32.const 0x3333)))
    (local.set $y (i32.and (i32.or (local.get $y) (i32.shl (local.get $y) (i32.const 1))) (i32.const 0x5555)))
    (i32.or (local.get $x) (i32.shl (local.get $y) (i32.const 1))))

  (func (export "prepare_center") (param $n i32)
    (local $i i32) (local $k i32) (local $idx i32) (local $cell i32) (local $sum i32) (local $c i32)
    (local $k8 i32) (local $ds f64) (local $du f64) (local $subS i32)
    (local $nTs0 f64) (local $nS f64) (local $u f64) (local $uNorm f64) (local $uAbs f64)
    (local $tilePosS f64) (local $sNorm f64) (local $xL f64) (local $xB f64) (local $bU f64) (local $rim f64)
    (local $singleSt i32)

    ;; 4,096-cell Morton Z-order spatial counting sort -> SPATIAL_ORD[0..n)
    (memory.fill (i32.const 32768) (i32.const 0) (i32.const 16384))
    (local.set $i (i32.const 0))
    (loop $h
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (local.set $c (i32.add (i32.const 32768) (i32.shl (call $morton (i32.load16_u (i32.add (i32.const 20480) (i32.shl (local.get $i) (i32.const 1))))) (i32.const 2))))
          (i32.store (local.get $c) (i32.add (i32.load (local.get $c)) (i32.const 1)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $h))))
    (local.set $i (i32.const 0))
    (loop $ps
      (if (i32.lt_u (local.get $i) (i32.const 16384))
        (then
          (local.set $c (i32.load (i32.add (i32.const 32768) (local.get $i))))
          (i32.store (i32.add (i32.const 32768) (local.get $i)) (local.get $sum))
          (local.set $sum (i32.add (local.get $sum) (local.get $c)))
          (local.set $i (i32.add (local.get $i) (i32.const 4)))
          (br $ps))))
    (local.set $i (i32.const 0))
    (loop $sc
      (if (i32.lt_u (local.get $i) (local.get $n))
        (then
          (local.set $c (i32.add (i32.const 32768) (i32.shl (call $morton (i32.load16_u (i32.add (i32.const 20480) (i32.shl (local.get $i) (i32.const 1))))) (i32.const 2))))
          (local.set $k (i32.load (local.get $c)))
          (i32.store (local.get $c) (i32.add (local.get $k) (i32.const 1)))
          (i32.store (i32.add (i32.const 24576) (i32.shl (local.get $k) (i32.const 2))) (local.get $i))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $sc))))

    (i32.store (i32.const 964) (i32.const 0))
    (i32.store (i32.const 968) (i32.const 0))
    (local.set $singleSt (i32.load (i32.const 952)))

    (local.set $k (i32.const 0))
    (loop $prep
      (if (i32.lt_u (local.get $k) (local.get $n))
        (then
          (local.set $idx (i32.load (i32.add (i32.const 24576) (i32.shl (local.get $k) (i32.const 2)))))
          (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
          (local.set $ds (f64.promote_f32 (f32.load (i32.add (i32.const 4096) (i32.shl (local.get $idx) (i32.const 2))))))
          (local.set $du (f64.promote_f32 (f32.load (i32.add (i32.const 12288) (i32.shl (local.get $idx) (i32.const 2))))))
          (local.set $cell (i32.load16_u (i32.add (i32.const 20480) (i32.shl (local.get $idx) (i32.const 1)))))
          (local.set $subS (i32.shr_u (i32.and (local.get $cell) (i32.const 63)) (i32.const 4)))
          (local.set $nTs0 (f64.add (f64.load (i32.const 896)) (f64.convert_i32_u (local.get $subS))))
          (local.set $nS (f64.sub (local.get $ds) (f64.convert_i32_u (i32.shl (local.get $subS) (i32.const 6)))))
          (local.set $u (f64.add (f64.load (i32.const 904)) (local.get $du)))
          (local.set $uNorm (f64.mul (local.get $u) (f64.load (i32.const 0))))
          (local.set $uAbs (f64.abs (local.get $uNorm)))
          (local.set $tilePosS (f64.add (local.get $nTs0) (f64.mul (local.get $nS) (f64.const 0.015625))))
          (local.set $sNorm (f64.mul (local.get $tilePosS) (f64.load (i32.const 8))))
          (if (f64.ge (local.get $sNorm) (f64.const 1.0)) (then (local.set $sNorm (f64.const 0.0))))
          (local.set $xL (f64.mul (local.get $tilePosS) (f64.const 0.015625)))
          (if (f64.ge (local.get $xL) (f64.load (i32.const 24))) (then (local.set $xL (f64.const 0.0))))
          (local.set $xB (f64.mul (local.get $sNorm) (f64.load (i32.const 32))))
          (local.set $rim (call $rim_scale (local.get $uAbs)))

          (f64.store (i32.add (i32.const 57344) (local.get $k8)) (local.get $nTs0))
          (f64.store (i32.add (i32.const 73728) (local.get $k8)) (local.get $nS))
          (f64.store (i32.add (i32.const 90112) (local.get $k8)) (local.get $u))
          (f64.store (i32.add (i32.const 876544) (local.get $k8)) (local.get $uAbs))
          (f64.store (i32.add (i32.const 106496) (local.get $k8)) (f64.add (f64.mul (local.get $nTs0) (f64.const 64.0)) (local.get $nS)))
          (f64.store (i32.add (i32.const 122880) (local.get $k8)) (local.get $sNorm))
          (f64.store (i32.add (i32.const 139264) (local.get $k8)) (local.get $uNorm))
          (f64.store (i32.add (i32.const 155648) (local.get $k8)) (local.get $rim))
          (f64.store (i32.add (i32.const 172032) (local.get $k8)) (local.get $xL))
          (f64.store (i32.add (i32.const 188416) (local.get $k8)) (local.get $xB))

          (f64.store (i32.add (i32.const 229376) (local.get $k8)) (local.get $xL))
          (f64.store (i32.add (i32.const 262144) (local.get $k8)) (f64.mul (local.get $u) (f64.const 0.000244140625)))
          (f64.store (i32.add (i32.const 294912) (local.get $k8)) (local.get $xB))
          (local.set $bU (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025))))
          (f64.store (i32.add (i32.const 327680) (local.get $k8))
            (f64.mul (f64.add (local.get $bU) (f64.mul (f64.load (i32.const 48)) (local.get $uNorm))) (f64.const 2.0)))
          (f64.store (i32.add (i32.const 360448) (local.get $k8))
            (f64.add (f64.mul (local.get $bU) (f64.const 6.283185307179586)) (f64.load (i32.const 56))))
          (f64.store (i32.add (i32.const 425984) (local.get $k8)) (local.get $rim))
          (f64.store (i32.add (i32.const 524288) (local.get $k8)) (f64.load (i32.add (i32.const 106496) (local.get $k8))))
          (f64.store (i32.add (i32.const 557056) (local.get $k8)) (local.get $u))

          (if (i32.ge_s (local.get $singleSt) (i32.const 0))
            (then
              (call $set_single_prov_pt (local.get $k) (i32.const -1))
              (i32.store (i32.add (i32.const 221184) (i32.shl (local.get $k) (i32.const 2))) (i32.const -2)))
            (else
              (i32.store (i32.add (i32.const 221184) (i32.shl (local.get $k) (i32.const 2)))
                (call $eval_prov_pt (local.get $k)
                  (f64.mul (local.get $sNorm) (f64.load (i32.const 40)))
                  (f64.mul (local.get $uNorm) (f64.const 2.0))
                  (i32.const 1)))))

          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $prep)))))

  (func (export "prepare_dx") (param $s1 i32)
    (local $j i32) (local $k i32) (local $k8 i32) (local $mP i32) (local $m16 i32)
    (local $nTs0 f64) (local $nS f64) (local $tsP f64) (local $sP f64) (local $tsM f64) (local $sM f64)
    (local $tiles0 f64) (local $u f64) (local $uNorm f64) (local $yL f64) (local $yB f64)
    (local $yP f64) (local $stSingle i32) (local $provPer f64)
    (local $ts2 v128) (local $s2 v128) (local $tp2 v128) (local $sn2 v128) (local $xl2 v128)
    (local.set $provPer (f64.load (i32.const 40)))
    (i32.store (i32.const 964) (i32.const 0))
    (i32.store (i32.const 968) (i32.const 0))
    (local.set $tiles0 (f64.load (i32.const 16)))
    (local.set $j (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $j) (local.get $s1))
        (then
          (local.set $k (i32.load (i32.add (i32.const 49152) (i32.shl (local.get $j) (i32.const 2)))))
          (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
          (local.set $nTs0 (f64.load (i32.add (i32.const 57344) (local.get $k8))))
          (local.set $nS (f64.load (i32.add (i32.const 73728) (local.get $k8))))
          (local.set $tsP (local.get $nTs0))
          (local.set $sP (f64.add (local.get $nS) (f64.const 1.0)))
          (local.set $tsM (local.get $nTs0))
          (local.set $sM (f64.sub (local.get $nS) (f64.const 1.0)))
          (if (f64.ge (local.get $sP) (f64.const 64.0))
            (then
              (local.set $sP (f64.sub (local.get $sP) (f64.const 64.0)))
              (local.set $tsP (f64.add (local.get $tsP) (f64.const 1.0)))
              (if (f64.ge (local.get $tsP) (local.get $tiles0)) (then (local.set $tsP (f64.const 0.0))))))
          (if (f64.lt (local.get $sM) (f64.const 0.0))
            (then
              (local.set $sM (f64.add (local.get $sM) (f64.const 64.0)))
              (local.set $tsM (f64.sub (local.get $tsM) (f64.const 1.0)))
              (if (f64.lt (local.get $tsM) (f64.const 0.0)) (then (local.set $tsM (f64.sub (local.get $tiles0) (f64.const 1.0)))))))

          (local.set $u (f64.load (i32.add (i32.const 90112) (local.get $k8))))
          (local.set $uNorm (f64.load (i32.add (i32.const 139264) (local.get $k8))))
          (local.set $yL (f64.mul (local.get $u) (f64.const 0.000244140625)))
          (local.set $yB (f64.mul (f64.add (f64.sqrt (f64.add (f64.mul (local.get $uNorm) (local.get $uNorm)) (f64.const 0.0025)))
                                           (f64.mul (f64.load (i32.const 48)) (local.get $uNorm))) (f64.const 2.0)))
          (local.set $mP (i32.shl (local.get $j) (i32.const 1)))
          (local.set $m16 (i32.shl (local.get $j) (i32.const 4)))

          ;; Paired f64x2 dx coordinate transform + splat stores for invariant y/bands/rim/u
          (local.set $ts2 (f64x2.replace_lane 1 (f64x2.splat (local.get $tsP)) (local.get $tsM)))
          (local.set $s2 (f64x2.replace_lane 1 (f64x2.splat (local.get $sP)) (local.get $sM)))
          (local.set $tp2 (f64x2.add (local.get $ts2) (f64x2.mul (local.get $s2) (v128.const f64x2 0.015625 0.015625))))
          (local.set $sn2 (f64x2.mul (local.get $tp2) (f64x2.splat (f64.load (i32.const 8)))))
          (local.set $sn2 (v128.andnot (local.get $sn2) (f64x2.ge (local.get $sn2) (v128.const f64x2 1.0 1.0))))
          (local.set $xl2 (f64x2.mul (local.get $tp2) (v128.const f64x2 0.015625 0.015625)))
          (local.set $xl2 (v128.andnot (local.get $xl2) (f64x2.ge (local.get $xl2) (f64x2.splat (f64.load (i32.const 24))))))

          (v128.store (i32.add (i32.const 229376) (local.get $m16)) (local.get $xl2))
          (v128.store (i32.add (i32.const 262144) (local.get $m16)) (f64x2.splat (local.get $yL)))
          (v128.store (i32.add (i32.const 294912) (local.get $m16)) (f64x2.mul (local.get $sn2) (f64x2.splat (f64.load (i32.const 32)))))
          (v128.store (i32.add (i32.const 327680) (local.get $m16)) (f64x2.splat (local.get $yB)))
          (v128.store (i32.add (i32.const 393216) (local.get $m16)) (f64x2.splat (f64.load (i32.add (i32.const 204800) (local.get $k8)))))
          (v128.store (i32.add (i32.const 425984) (local.get $m16)) (f64x2.splat (f64.load (i32.add (i32.const 155648) (local.get $k8)))))
          (v128.store (i32.add (i32.const 524288) (local.get $m16)) (f64x2.add (f64x2.mul (local.get $ts2) (v128.const f64x2 64.0 64.0)) (local.get $s2)))
          (v128.store (i32.add (i32.const 557056) (local.get $m16)) (f64x2.splat (local.get $u)))

          (local.set $stSingle (i32.load (i32.add (i32.const 221184) (i32.shl (local.get $k) (i32.const 2)))))
          (if (i32.ne (local.get $stSingle) (i32.const -1))
            (then
              (call $set_single_prov_pt (local.get $mP) (local.get $stSingle))
              (call $set_single_prov_pt (i32.add (local.get $mP) (i32.const 1)) (local.get $stSingle)))
            (else
              (local.set $yP (f64.mul (local.get $uNorm) (f64.const 2.0)))
              (drop (call $eval_prov_pt (local.get $mP) (f64.mul (f64x2.extract_lane 0 (local.get $sn2)) (local.get $provPer)) (local.get $yP) (i32.const 0)))
              (drop (call $eval_prov_pt (i32.add (local.get $mP) (i32.const 1)) (f64.mul (f64x2.extract_lane 1 (local.get $sn2)) (local.get $provPer)) (local.get $yP) (i32.const 0)))))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $lp)))))

  (func (export "prepare_dy") (param $s2 i32)
    (local $m i32) (local $k i32) (local $k8 i32) (local $u f64) (local $xP f64) (local $stSingle i32) (local $mP i32) (local $m16 i32)
    (local $uv2 v128) (local $uN2 v128) (local $bU2 v128)
    (i32.store (i32.const 964) (i32.const 0))
    (i32.store (i32.const 968) (i32.const 0))
    (local.set $m (i32.const 0))
    (loop $lp
      (if (i32.lt_u (local.get $m) (local.get $s2))
        (then
          (local.set $k (i32.load (i32.add (i32.const 49152) (i32.shl (local.get $m) (i32.const 2)))))
          (local.set $k8 (i32.shl (local.get $k) (i32.const 3)))
          (local.set $u (f64.load (i32.add (i32.const 90112) (local.get $k8))))
          (local.set $mP (i32.shl (local.get $m) (i32.const 1)))
          (local.set $m16 (i32.shl (local.get $m) (i32.const 4)))

          ;; Paired f64x2 dy coordinate transform (u+1, u-1) + splat stores for invariant x/sAbs
          (local.set $uv2 (f64x2.add (f64x2.splat (local.get $u)) (v128.const f64x2 1.0 -1.0)))
          (local.set $uN2 (f64x2.mul (local.get $uv2) (f64x2.splat (f64.load (i32.const 0)))))
          (local.set $bU2 (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $uN2) (local.get $uN2)) (v128.const f64x2 0.0025 0.0025))))

          (v128.store (i32.add (i32.const 229376) (local.get $m16)) (f64x2.splat (f64.load (i32.add (i32.const 172032) (local.get $k8)))))
          (v128.store (i32.add (i32.const 262144) (local.get $m16)) (f64x2.mul (local.get $uv2) (v128.const f64x2 0.000244140625 0.000244140625)))
          (v128.store (i32.add (i32.const 294912) (local.get $m16)) (f64x2.splat (f64.load (i32.add (i32.const 188416) (local.get $k8)))))
          (v128.store (i32.add (i32.const 327680) (local.get $m16))
            (f64x2.mul (f64x2.add (local.get $bU2) (f64x2.mul (f64x2.splat (f64.load (i32.const 48))) (local.get $uN2))) (v128.const f64x2 2.0 2.0)))
          (v128.store (i32.add (i32.const 360448) (local.get $m16))
            (f64x2.add (f64x2.mul (local.get $bU2) (v128.const f64x2 6.283185307179586 6.283185307179586)) (f64x2.splat (f64.load (i32.const 56)))))
          (v128.store (i32.add (i32.const 425984) (local.get $m16)) (call $rim_scale2 (f64x2.abs (local.get $uN2))))
          (v128.store (i32.add (i32.const 524288) (local.get $m16)) (f64x2.splat (f64.load (i32.add (i32.const 106496) (local.get $k8)))))
          (v128.store (i32.add (i32.const 557056) (local.get $m16)) (local.get $uv2))

          (local.set $stSingle (i32.load (i32.add (i32.const 221184) (i32.shl (local.get $k) (i32.const 2)))))
          (if (i32.ne (local.get $stSingle) (i32.const -1))
            (then
              (call $set_single_prov_pt (local.get $mP) (local.get $stSingle))
              (call $set_single_prov_pt (i32.add (local.get $mP) (i32.const 1)) (local.get $stSingle)))
            (else
              (local.set $xP (f64.mul (f64.load (i32.add (i32.const 122880) (local.get $k8))) (f64.load (i32.const 40))))
              (drop (call $eval_prov_pt (local.get $mP) (local.get $xP) (f64.mul (f64x2.extract_lane 0 (local.get $uN2)) (f64.const 2.0)) (i32.const 0)))
              (drop (call $eval_prov_pt (i32.add (local.get $mP) (i32.const 1)) (local.get $xP) (f64.mul (f64x2.extract_lane 1 (local.get $uN2)) (f64.const 2.0)) (i32.const 0)))))
          (local.set $m (i32.add (local.get $m) (i32.const 1)))
          (br $lp)))))
)

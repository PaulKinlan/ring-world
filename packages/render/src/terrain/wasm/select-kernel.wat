;; Zero-import synchronous WAT kernel for terrain CDLOD quadtree selection,
;; ring-curved 8-plane frustum culling, horizon bounds, LOD split & cap binary search.
;; Strictly <= 4,096 B compiled.
;;
;; Linear memory layout (3 pages = 196,608 B):
;;   0x0000 .. 0x001F  (32 B)    result/query header:
;;                                 0x00: i32 status (0=done, 1=query_bounds, 2=buffer_overflow)
;;                                 0x04: i32 count
;;                                 0x08: i32 queryLevel
;;                                 0x10: f64 queryTs
;;                                 0x18: f64 queryTu
;;   0x0020 .. 0x00FF  (224 B)   cfg[26] f64 (written by JS once per call)
;;   0x0100 .. 0x01FF  (256 B)   planes[32] f64 SoA (nx[0..7], ny[0..7], nz[0..7], d[0..7])
;;   0x0200 .. 0x022F  (48 B)    samples[6] f64
;;   0x0240 .. 0x0287  (72 B)    sortTmp[9] f64
;;   0x0300 .. 0x08FF  (1,536 B) dfs stack (64 frames x 24 B: i32 level @0, f64 ts @8, f64 tu @16)
;;   0x1000 .. 0x13FF  (1,024 B) bcValid[1024] u8
;;   0x1400 .. 0x17FF  (1,024 B) bcHas[1024] u8
;;   0x1800 .. 0x27FF  (4,096 B) bcLevel[1024] i32
;;   0x2800 .. 0x47FF  (8 KB)    bcTs[1024] f64
;;   0x4800 .. 0x67FF  (8 KB)    bcTu[1024] f64
;;   0x6800 .. 0x87FF  (8 KB)    bcMinH[1024] f64
;;   0x8800 .. 0xA7FF  (8 KB)    bcMaxH[1024] f64
;;   0xB000 .. 0x2EFFF (144 KB)  outTiles[2048 x 72 B]: 9 f64s/tile
(module
  (memory (export "memory") 3 3)

  (global $gC (mut f64) (f64.const 0))
  (global $gR (mut f64) (f64.const 0))
  (global $gHalfW (mut f64) (f64.const 0))
  (global $gCamTs0 (mut f64) (f64.const 0))
  (global $gCamS (mut f64) (f64.const 0))
  (global $gCamU (mut f64) (f64.const 0))
  (global $gCamH (mut f64) (f64.const 0))
  (global $gDz (mut f64) (f64.const 0))
  (global $gFlags (mut i32) (i32.const 0))

  (global $gPhase (mut i32) (i32.const 0))
  (global $gSearchStep (mut i32) (i32.const 0))
  (global $gSearchLo (mut f64) (f64.const 0))
  (global $gSearchHi (mut f64) (f64.const 0))
  (global $gSearchMid (mut f64) (f64.const 0))
  (global $gFloorLod (mut f64) (f64.const 3.5))

  (global $gLodC (mut f64) (f64.const 4))
  (global $gMorphStartRatio (mut f64) (f64.const 0.9))
  (global $gMaxDrawDist (mut f64) (f64.const 0))
  (global $gCountOnly (mut i32) (i32.const 0))
  (global $gStopAtCap (mut i32) (i32.const 0))
  (global $gOverflowed (mut i32) (i32.const 0))
  (global $gCount (mut i32) (i32.const 0))
  (global $gSp (mut i32) (i32.const 0))
  (global $gWrapAll (mut i32) (i32.const 0))
  (global $gSpan (mut i32) (i32.const 0))
  (global $gRootTsIdx (mut f64) (f64.const 0))
  (global $gRootTu (mut i32) (i32.const 0))
  (global $gTuStart (mut i32) (i32.const 0))
  (global $gTuEnd (mut i32) (i32.const 0))

  (func $cfg (param $i i32) (result f64)
    (f64.load (i32.add (i32.const 0x0020) (i32.shl (local.get $i) (i32.const 3))))
  )

  ;; Cody-Waite octant-reduced sin(x) (needCos=0) or cos(x) (needCos=1), error < 1e-14.
  (func $trig (param $x f64) (param $needCos i32) (result f64)
    (local $qf f64) (local $r f64) (local $r2 f64) (local $idx i32) (local $sign f64)
    (local.set $qf (f64.nearest (f64.mul (local.get $x) (f64.const 0.6366197723675814))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $qf) (f64.const 1.5707963267341256))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 6.077100506301006e-11))))
    (local.set $r (f64.sub (local.get $r) (f64.mul (local.get $qf) (f64.const 2.0222662487959507e-21))))
    (local.set $r2 (f64.mul (local.get $r) (local.get $r)))
    (local.set $idx (i32.and (i32.add (i32.wrap_i64 (i64.trunc_sat_f64_s (local.get $qf))) (local.get $needCos)) (i32.const 3)))
    (local.set $sign (select (f64.const -1.0) (f64.const 1.0) (i32.ge_s (local.get $idx) (i32.const 2))))

    (if (result f64) (i32.and (local.get $idx) (i32.const 1))
      (then
        (f64.mul (local.get $sign)
          (f64.add (f64.const 1.0) (f64.mul (local.get $r2)
            (f64.add (f64.const -0.5) (f64.mul (local.get $r2)
              (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $r2)
                (f64.add (f64.const -0.001388888888888889) (f64.mul (local.get $r2)
                  (f64.add (f64.const 2.48015873015873e-5) (f64.mul (local.get $r2)
                    (f64.add (f64.const -2.755731922398589e-7) (f64.mul (local.get $r2) (f64.const 2.08767569878681e-9)))
                  ))
                ))
              ))
            ))
          ))
        )
      )
      (else
        (f64.mul (local.get $sign)
          (f64.add (local.get $r) (f64.mul (local.get $r) (f64.mul (local.get $r2)
            (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $r2)
              (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $r2)
                (f64.add (f64.const -1.984126984126984e-4) (f64.mul (local.get $r2)
                  (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $r2)
                    (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $r2) (f64.const 1.6059043836821613e-10)))
                  ))
                ))
              ))
            ))
          )))
        )
      )
    )
  )

  (func $fmod (param $a f64) (param $b f64) (result f64)
    (f64.sub (local.get $a) (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $b))) (local.get $b)))
  )

  (func $floor_mod (param $a f64) (param $n f64) (result f64)
    (local $m f64)
    (local.set $m (call $fmod (local.get $a) (local.get $n)))
    (select (f64.add (local.get $m) (local.get $n)) (local.get $m) (f64.lt (local.get $m) (f64.const 0.0)))
  )

  (func $delta_along (param $bts0 f64) (param $bs f64) (result f64)
    (local $tiles f64) (local $dt f64) (local $half f64) (local $d f64)
    (local.set $tiles (f64.div (global.get $gC) (f64.const 64.0)))
    (local.set $half (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (call $fmod (f64.sub (local.get $bts0) (global.get $gCamTs0)) (local.get $tiles)))
    (if (f64.gt (local.get $dt) (local.get $half))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else (if (f64.lt (local.get $dt) (f64.neg (local.get $half))) (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))))
    )
    (local.set $d (call $fmod (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (global.get $gCamS))) (global.get $gC)))
    (local.set $half (f64.mul (global.get $gC) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (global.get $gC))))
      (else (if (f64.le (local.get $d) (f64.neg (local.get $half))) (then (local.set $d (f64.add (local.get $d) (global.get $gC))))))
    )
    (local.get $d)
  )

  (func $tile_intersects_frustum
    (param $ds0 f64) (param $ds1 f64) (param $du0 f64) (param $du1 f64)
    (param $hasBounds i32) (param $minH f64) (param $maxH f64)
    (result i32)

    (local $sc i32) (local $qtrC f64) (local $invR f64)
    (local $minX f64) (local $maxX f64) (local $minZ f64) (local $maxZ f64)
    (local $i i32) (local $theta f64) (local $sinH f64) (local $sag f64) (local $po i32) (local $step i32)
    (local $rVec v128) (local $zBaseVec v128)
    (local $minXVec v128) (local $maxXVec v128) (local $minZVec v128) (local $maxZVec v128)
    (local $xVec v128) (local $zVec v128)
    (local $zeroV v128) (local $nxV v128) (local $nyV v128) (local $nzV v128) (local $dotV v128)
    (local $minXV v128) (local $maxXV v128) (local $du0V v128) (local $du1V v128)
    (local $minZV v128) (local $maxZV v128)

    (if (i32.eqz (local.get $hasBounds))
      (then
        (local.set $minH (call $cfg (i32.const 17)))
        (local.set $maxH (call $cfg (i32.const 18)))
      )
    )
    (local.set $sc (i32.const 3))
    (f64.store (i32.const 0x0200) (local.get $ds0))
    (f64.store (i32.const 0x0208) (local.get $ds1))
    (f64.store (i32.const 0x0210) (f64.mul (f64.const 0.5) (f64.add (local.get $ds0) (local.get $ds1))))
    (if (i32.and (f64.lt (local.get $ds0) (f64.const 0.0)) (f64.gt (local.get $ds1) (f64.const 0.0)))
      (then
        (f64.store (i32.add (i32.const 0x0200) (i32.shl (local.get $sc) (i32.const 3))) (f64.const 0.0))
        (local.set $sc (i32.add (local.get $sc) (i32.const 1)))
      )
    )
    (local.set $qtrC (f64.mul (global.get $gR) (f64.const 1.5707963267948966)))
    (if (i32.and (f64.lt (local.get $ds0) (local.get $qtrC)) (f64.gt (local.get $ds1) (local.get $qtrC)))
      (then
        (f64.store (i32.add (i32.const 0x0200) (i32.shl (local.get $sc) (i32.const 3))) (local.get $qtrC))
        (local.set $sc (i32.add (local.get $sc) (i32.const 1)))
      )
    )
    (if (i32.and (f64.lt (local.get $ds0) (f64.neg (local.get $qtrC))) (f64.gt (local.get $ds1) (f64.neg (local.get $qtrC))))
      (then
        (f64.store (i32.add (i32.const 0x0200) (i32.shl (local.get $sc) (i32.const 3))) (f64.neg (local.get $qtrC)))
        (local.set $sc (i32.add (local.get $sc) (i32.const 1)))
      )
    )

    (local.set $invR (f64.div (f64.const 1.0) (global.get $gR)))
    (local.set $rVec
      (f64x2.replace_lane 1
        (f64x2.splat (f64.sub (global.get $gR) (local.get $minH)))
        (f64.sub (global.get $gR) (local.get $maxH))
      )
    )
    (local.set $minZVec (local.tee $minXVec (f64x2.splat (f64.const inf))))
    (local.set $maxZVec (local.tee $maxXVec (f64x2.splat (f64.const -inf))))
    (if (local.get $hasBounds)
      (then
        (local.set $zBaseVec
          (f64x2.replace_lane 1
            (f64x2.splat (f64.sub (local.get $minH) (global.get $gCamH)))
            (f64.sub (local.get $maxH) (global.get $gCamH))
          )
        )
      )
    )

    (local.set $i (i32.const 0))
    (block $done_s
      (loop $loop_s
        (br_if $done_s (i32.ge_s (local.get $i) (local.get $sc)))
        (local.set $theta (f64.mul (f64.load (i32.add (i32.const 0x0200) (i32.shl (local.get $i) (i32.const 3)))) (local.get $invR)))
        (local.set $xVec (f64x2.mul (local.get $rVec) (f64x2.splat (call $trig (local.get $theta) (i32.const 0)))))
        (local.set $minXVec (f64x2.min (local.get $minXVec) (local.get $xVec)))
        (local.set $maxXVec (f64x2.max (local.get $maxXVec) (local.get $xVec)))
        (if (local.get $hasBounds)
          (then
            (local.set $sinH (call $trig (f64.mul (f64.const 0.5) (local.get $theta)) (i32.const 0)))
            (local.set $zVec
              (f64x2.add
                (local.get $zBaseVec)
                (f64x2.mul (local.get $rVec) (f64x2.splat (f64.mul (f64.const 2.0) (f64.mul (local.get $sinH) (local.get $sinH)))))
              )
            )
            (local.set $minZVec (f64x2.min (local.get $minZVec) (local.get $zVec)))
            (local.set $maxZVec (f64x2.max (local.get $maxZVec) (local.get $zVec)))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_s)
      )
    )
    (local.set $minX (f64.min (f64x2.extract_lane 0 (local.get $minXVec)) (f64x2.extract_lane 1 (local.get $minXVec))))
    (local.set $maxX (f64.max (f64x2.extract_lane 0 (local.get $maxXVec)) (f64x2.extract_lane 1 (local.get $maxXVec))))
    (if (local.get $hasBounds)
      (then
        (local.set $minZ (f64.min (f64x2.extract_lane 0 (local.get $minZVec)) (f64x2.extract_lane 1 (local.get $minZVec))))
        (local.set $maxZ (f64.max (f64x2.extract_lane 0 (local.get $maxZVec)) (f64x2.extract_lane 1 (local.get $maxZVec))))
      )
    )

    (local.set $theta (f64.mul (f64.abs (f64.sub (local.get $ds1) (local.get $ds0))) (local.get $invR)))
    (if (f64.gt (local.get $theta) (f64.const 0.02))
      (then
        (local.set $sag (f64.mul (global.get $gR) (f64.sub (f64.const 1.0) (call $trig (f64.mul (f64.const 0.5) (local.get $theta)) (i32.const 1)))))
        (local.set $minX (f64.sub (local.get $minX) (local.get $sag)))
        (local.set $maxX (f64.add (local.get $maxX) (local.get $sag)))
        (local.set $minZ (f64.sub (local.get $minZ) (local.get $sag)))
        (local.set $maxZ (f64.add (local.get $maxZ) (local.get $sag)))
      )
    )

    (local.set $zeroV (f64x2.splat (f64.const 0.0)))
    (local.set $minXV (f64x2.splat (local.get $minX)))
    (local.set $maxXV (f64x2.splat (local.get $maxX)))
    (local.set $du0V (f64x2.splat (local.get $du0)))
    (local.set $du1V (f64x2.splat (local.get $du1)))
    (local.set $minZV (f64x2.splat (local.get $minZ)))
    (local.set $maxZV (f64x2.splat (local.get $maxZ)))
    (local.set $po (select (i32.const 0) (i32.const 40) (local.get $hasBounds)))
    (local.set $step (select (i32.const 16) (i32.const 8) (local.get $hasBounds)))
    (block $done_p
      (loop $loop_p
        (br_if $done_p (i32.gt_s (local.get $po) (i32.const 48)))
        (local.set $nxV (v128.load offset=0x0100 (local.get $po)))
        (local.set $nyV (v128.load offset=0x0140 (local.get $po)))
        (local.set $nzV (v128.load offset=0x0180 (local.get $po)))
        (local.set $dotV
          (f64x2.add
            (f64x2.add
              (f64x2.mul (local.get $nxV) (v128.bitselect (local.get $maxXV) (local.get $minXV) (f64x2.ge (local.get $nxV) (local.get $zeroV))))
              (f64x2.mul (local.get $nyV) (v128.bitselect (local.get $du1V) (local.get $du0V) (f64x2.ge (local.get $nyV) (local.get $zeroV))))
            )
            (f64x2.add
              (f64x2.mul (local.get $nzV) (v128.bitselect (local.get $maxZV) (local.get $minZV) (f64x2.ge (local.get $nzV) (local.get $zeroV))))
              (v128.load offset=0x01C0 (local.get $po))
            )
          )
        )
        (if (v128.any_true (f64x2.lt (local.get $dotV) (local.get $zeroV)))
          (then (return (i32.const 0)))
        )
        (local.set $po (i32.add (local.get $po) (local.get $step)))
        (br $loop_p)
      )
    )
    (i32.const 1)
  )

  (func $push_stack (param $level i32) (param $ts f64) (param $tu f64)
    (local $addr i32)
    (local.set $addr (i32.add (i32.const 0x0300) (i32.mul (global.get $gSp) (i32.const 24))))
    (i32.store offset=0 (local.get $addr) (local.get $level))
    (f64.store offset=8 (local.get $addr) (local.get $ts))
    (f64.store offset=16 (local.get $addr) (local.get $tu))
    (global.set $gSp (i32.add (global.get $gSp) (i32.const 1)))
  )

  (func $start_traverse (param $nextLodC f64) (param $nextDrawDist f64) (param $probeOnly i32) (param $abortOnCap i32)
    (local $span i32) (local $tuS i32) (local $tuE i32) (local $mr f64)

    (global.set $gLodC (local.get $nextLodC))
    (local.set $mr
      (if (result f64) (i32.or (f64.ne (local.get $nextLodC) (local.get $nextLodC)) (f64.le (local.get $nextLodC) (f64.const 0.0)))
        (then (f64.const 0.95))
        (else
          (f64.min (f64.const 0.95) (f64.max (f64.const 0.65)
            (f64.div (f64.add (f64.mul (f64.const 0.5) (local.get $nextLodC)) (f64.const 1.4342135623730951)) (local.get $nextLodC))
          ))
        )
      )
    )
    (global.set $gMorphStartRatio (local.get $mr))
    (global.set $gMaxDrawDist (local.get $nextDrawDist))
    (global.set $gCountOnly (local.get $probeOnly))
    (global.set $gStopAtCap (local.get $abortOnCap))
    (global.set $gOverflowed (i32.const 0))
    (global.set $gCount (i32.const 0))
    (global.set $gSp (i32.const 0))

    (local.set $span (i32.add (i32.trunc_sat_f64_s (f64.ceil (f64.div (local.get $nextDrawDist) (call $cfg (i32.const 19))))) (i32.const 1)))
    (local.set $tuS (i32.sub (i32.trunc_sat_f64_s (call $cfg (i32.const 22))) (local.get $span)))
    (local.set $tuE (i32.trunc_sat_f64_s (call $cfg (i32.const 23))))
    (if (i32.gt_s (local.get $tuE) (local.get $tuS)) (then (local.set $tuS (local.get $tuE))))
    (local.set $tuE (i32.add (i32.trunc_sat_f64_s (call $cfg (i32.const 22))) (local.get $span)))
    (if (i32.lt_s (i32.trunc_sat_f64_s (call $cfg (i32.const 24))) (local.get $tuE))
      (then (local.set $tuE (i32.trunc_sat_f64_s (call $cfg (i32.const 24)))))
    )
    (global.set $gTuStart (local.get $tuS))
    (global.set $gTuEnd (local.get $tuE))

    (if (f64.ge (f64.convert_i32_s (i32.add (i32.shl (local.get $span) (i32.const 1)) (i32.const 1))) (call $cfg (i32.const 20)))
      (then
        (global.set $gWrapAll (i32.const 1))
        (global.set $gRootTsIdx (f64.const 0.0))
      )
      (else
        (global.set $gWrapAll (i32.const 0))
        (global.set $gSpan (local.get $span))
        (global.set $gRootTsIdx (f64.convert_i32_s (i32.sub (i32.const 0) (local.get $span))))
      )
    )
    (global.set $gRootTu (local.get $tuS))
  )

  (func $finish_node
    (param $level i32) (param $ts f64) (param $tu f64)
    (param $edgeM f64) (param $minDist f64) (param $clampS f64) (param $clampU f64)
    (result i32)

    (local $morphEnd f64) (local $morphStart f64) (local $cts f64) (local $ctu f64)
    (local $cl i32) (local $idx i32) (local $outOff i32) (local $viewDot f64)

    (local.set $morphEnd (f64.mul (global.get $gLodC) (local.get $edgeM)))
    (if (i32.and (i32.gt_s (local.get $level) (i32.const 0)) (f64.le (local.get $minDist) (f64.mul (local.get $morphEnd) (f64.const 0.5))))
      (then
        (local.set $cl (i32.sub (local.get $level) (i32.const 1)))
        (local.set $cts (f64.mul (local.get $ts) (f64.const 2.0)))
        (local.set $ctu (f64.mul (local.get $tu) (f64.const 2.0)))
        (call $push_stack (local.get $cl) (f64.add (local.get $cts) (f64.const 1.0)) (f64.add (local.get $ctu) (f64.const 1.0)))
        (call $push_stack (local.get $cl) (local.get $cts) (f64.add (local.get $ctu) (f64.const 1.0)))
        (call $push_stack (local.get $cl) (f64.add (local.get $cts) (f64.const 1.0)) (local.get $ctu))
        (call $push_stack (local.get $cl) (local.get $cts) (local.get $ctu))
        (return (i32.const 0))
      )
    )

    (local.set $idx (global.get $gCount))
    (global.set $gCount (i32.add (local.get $idx) (i32.const 1)))
    (if (i32.and (global.get $gStopAtCap) (f64.gt (f64.convert_i32_s (global.get $gCount)) (call $cfg (i32.const 14))))
      (then (global.set $gOverflowed (i32.const 1)) (return (i32.const 0)))
    )
    (if (global.get $gCountOnly) (then (return (i32.const 0))))
    (if (i32.ge_s (local.get $idx) (i32.const 2048)) (then (return (i32.const 1))))

    (local.set $morphStart (f64.mul (global.get $gMorphStartRatio) (local.get $morphEnd)))
    (local.set $viewDot
      (if (result f64) (i32.and (f64.eq (local.get $clampS) (f64.const 0.0)) (f64.eq (local.get $clampU) (f64.const 0.0)))
        (then (f64.const 1.0))
        (else
          (f64.min (f64.const 1.0) (f64.max (f64.const -1.0)
            (f64.div
              (f64.sub
                (f64.add (f64.mul (local.get $clampS) (call $cfg (i32.const 9))) (f64.mul (local.get $clampU) (call $cfg (i32.const 10))))
                (f64.mul (global.get $gDz) (call $cfg (i32.const 11)))
              )
              (f64.max (f64.const 1e-6) (local.get $minDist))
            )
          ))
        )
      )
    )

    (local.set $outOff (i32.add (i32.const 0xB000) (i32.mul (local.get $idx) (i32.const 72))))
    (f64.store offset=0 (local.get $outOff) (f64.convert_i32_s (local.get $level)))
    (f64.store offset=8 (local.get $outOff) (local.get $ts))
    (f64.store offset=16 (local.get $outOff) (local.get $tu))
    (f64.store offset=24 (local.get $outOff)
      (f64.min (f64.const 1.0) (f64.max (f64.const 0.0)
        (f64.div (f64.sub (local.get $minDist) (local.get $morphStart)) (f64.max (f64.const 1e-6) (f64.sub (local.get $morphEnd) (local.get $morphStart))))
      ))
    )
    (f64.store offset=32 (local.get $outOff) (local.get $morphStart))
    (f64.store offset=40 (local.get $outOff) (local.get $morphEnd))
    (f64.store offset=48 (local.get $outOff) (local.get $minDist))
    (f64.store offset=56 (local.get $outOff) (f64.div (f64.mul (local.get $edgeM) (call $cfg (i32.const 8))) (f64.max (f64.const 1.0) (local.get $minDist))))
    (f64.store offset=64 (local.get $outOff) (local.get $viewDot))
    (i32.const 0)
  )

  (func $bc_hash (param $level i32) (param $ts f64) (param $tu f64) (result i32)
    (i32.and
      (i32.xor
        (i32.mul (local.get $level) (i32.const 73856093))
        (i32.xor
          (i32.mul (i32.trunc_sat_f64_s (local.get $ts)) (i32.const 19349663))
          (i32.mul (i32.trunc_sat_f64_s (local.get $tu)) (i32.const 83492791))
        )
      )
      (i32.const 1023)
    )
  )

  (func $run_traverse (result i32)
    (local $addr i32) (local $level i32) (local $ts f64) (local $tu f64)
    (local $edgeM f64) (local $u0 f64) (local $u1 f64) (local $scale0 f64)
    (local $dsCenter f64) (local $ds0 f64) (local $ds1 f64) (local $du0 f64) (local $du1 f64)
    (local $clampS f64) (local $clampU f64) (local $minDist f64) (local $cdu0 f64) (local $cdu1 f64)
    (local $h i32) (local $hasB i32) (local $minH f64) (local $maxH f64)

    (block $done_t
      (loop $loop_t
        (br_if $done_t (global.get $gOverflowed))

        (if (i32.gt_s (global.get $gSp) (i32.const 0))
          (then
            (global.set $gSp (i32.sub (global.get $gSp) (i32.const 1)))
            (local.set $addr (i32.add (i32.const 0x0300) (i32.mul (global.get $gSp) (i32.const 24))))
            (local.set $level (i32.load offset=0 (local.get $addr)))
            (local.set $ts (f64.load offset=8 (local.get $addr)))
            (local.set $tu (f64.load offset=16 (local.get $addr)))
          )
          (else
            (block $have_root
              (loop $root_next
                (if (global.get $gWrapAll)
                  (then (br_if $done_t (f64.ge (global.get $gRootTsIdx) (call $cfg (i32.const 20)))))
                  (else (br_if $done_t (f64.gt (global.get $gRootTsIdx) (f64.convert_i32_s (global.get $gSpan)))))
                )
                (if (i32.le_s (global.get $gRootTu) (global.get $gTuEnd))
                  (then
                    (local.set $level (i32.const 12))
                    (local.set $ts (call $floor_mod (f64.add (call $cfg (i32.const 21)) (global.get $gRootTsIdx)) (call $cfg (i32.const 20))))
                    (local.set $tu (f64.convert_i32_s (global.get $gRootTu)))
                    (global.set $gRootTu (i32.add (global.get $gRootTu) (i32.const 1)))
                    (br $have_root)
                  )
                )
                (global.set $gRootTsIdx (f64.add (global.get $gRootTsIdx) (f64.const 1.0)))
                (global.set $gRootTu (global.get $gTuStart))
                (br $root_next)
              )
            )
          )
        )

        (local.set $edgeM (f64.convert_i32_s (i32.shl (i32.const 64) (local.get $level))))
        (local.set $u0 (f64.mul (local.get $tu) (local.get $edgeM)))
        (local.set $u1 (f64.add (local.get $u0) (local.get $edgeM)))
        (if (i32.or (f64.le (local.get $u1) (f64.neg (global.get $gHalfW))) (f64.ge (local.get $u0) (global.get $gHalfW)))
          (then (br $loop_t))
        )

        (local.set $scale0 (f64.convert_i32_s (i32.shl (i32.const 1) (local.get $level))))
        (local.set $dsCenter
          (if (result f64) (i32.eqz (local.get $level))
            (then (call $delta_along (local.get $ts) (f64.const 32.0)))
            (else
              (call $delta_along
                (f64.add (f64.mul (local.get $ts) (local.get $scale0)) (f64.convert_i32_s (i32.shr_s (i32.shl (i32.const 1) (local.get $level)) (i32.const 1))))
                (f64.const 0.0)
              )
            )
          )
        )
        (local.set $ds0 (f64.sub (local.get $dsCenter) (f64.mul (local.get $edgeM) (f64.const 0.5))))
        (local.set $ds1 (f64.add (local.get $dsCenter) (f64.mul (local.get $edgeM) (f64.const 0.5))))
        (local.set $du0 (f64.sub (local.get $u0) (global.get $gCamU)))
        (local.set $du1 (f64.sub (local.get $u1) (global.get $gCamU)))

        (local.set $clampS (select (local.get $ds0) (f64.min (f64.const 0.0) (local.get $ds1)) (f64.gt (local.get $ds0) (f64.const 0.0))))
        (local.set $clampU (select (local.get $du0) (f64.min (f64.const 0.0) (local.get $du1)) (f64.gt (local.get $du0) (f64.const 0.0))))
        (local.set $minDist
          (f64.sqrt (f64.add (f64.add (f64.mul (local.get $clampS) (local.get $clampS)) (f64.mul (local.get $clampU) (local.get $clampU))) (f64.mul (global.get $gDz) (global.get $gDz))))
        )
        (if (f64.gt (local.get $minDist) (global.get $gMaxDrawDist)) (then (br $loop_t)))

        (if (i32.and (i32.and (global.get $gFlags) (i32.const 1)) (f64.gt (local.get $minDist) (f64.min (local.get $edgeM) (f64.const 256.0))))
          (then
            (local.set $cdu0 (f64.max (local.get $du0) (f64.sub (f64.neg (global.get $gHalfW)) (global.get $gCamU))))
            (local.set $cdu1 (f64.min (local.get $du1) (f64.sub (global.get $gHalfW) (global.get $gCamU))))
            (local.set $hasB (i32.const 0))
            (local.set $minH (f64.const 0.0))
            (local.set $maxH (f64.const 0.0))

            (if (i32.and (global.get $gFlags) (i32.const 2))
              (then
                (local.set $h (call $bc_hash (local.get $level) (local.get $ts) (local.get $tu)))
                (if
                  (i32.and
                    (i32.load8_u (i32.add (i32.const 0x1000) (local.get $h)))
                    (i32.and
                      (i32.eq (i32.load (i32.add (i32.const 0x1800) (i32.shl (local.get $h) (i32.const 2)))) (local.get $level))
                      (i32.and
                        (f64.eq (f64.load (i32.add (i32.const 0x2800) (i32.shl (local.get $h) (i32.const 3)))) (local.get $ts))
                        (f64.eq (f64.load (i32.add (i32.const 0x4800) (i32.shl (local.get $h) (i32.const 3)))) (local.get $tu))
                      )
                    )
                  )
                  (then
                    (local.set $hasB (i32.load8_u (i32.add (i32.const 0x1400) (local.get $h))))
                    (local.set $minH (f64.load (i32.add (i32.const 0x6800) (i32.shl (local.get $h) (i32.const 3)))))
                    (local.set $maxH (f64.load (i32.add (i32.const 0x8800) (i32.shl (local.get $h) (i32.const 3)))))
                  )
                  (else
                    ;; Cache miss: re-push node on stack so resume pops directly into a cache hit.
                    (call $push_stack (local.get $level) (local.get $ts) (local.get $tu))
                    (i32.store (i32.const 0x08) (local.get $level))
                    (f64.store (i32.const 0x10) (local.get $ts))
                    (f64.store (i32.const 0x18) (local.get $tu))
                    (i32.store (i32.const 0x00) (i32.const 1))
                    (return (i32.const 1))
                  )
                )
              )
              (else
                (if (i32.and (global.get $gFlags) (i32.const 4))
                  (then
                    (local.set $hasB (i32.const 1))
                    (local.set $minH (call $cfg (i32.const 15)))
                    (local.set $maxH (call $cfg (i32.const 16)))
                  )
                )
              )
            )
            (if (i32.eqz (call $tile_intersects_frustum (local.get $ds0) (local.get $ds1) (local.get $cdu0) (local.get $cdu1) (local.get $hasB) (local.get $minH) (local.get $maxH)))
              (then (br $loop_t))
            )
          )
        )

        (if (call $finish_node (local.get $level) (local.get $ts) (local.get $tu) (local.get $edgeM) (local.get $minDist) (local.get $clampS) (local.get $clampU))
          (then (return (i32.const 2)))
        )
        (br $loop_t)
      )
    )
    (i32.const 0)
  )

  (func $sort_and_clamp_cap
    (local $n i32) (local $i i32) (local $j i32) (local $curOff i32)
    (local $curDist f64) (local $prevOff i32) (local $capInt i32)

    (local.set $n (global.get $gCount))
    (local.set $capInt (i32.trunc_sat_f64_s (call $cfg (i32.const 14))))
    (if (i32.gt_s (local.get $n) (local.get $capInt))
      (then
        (local.set $i (i32.const 1))
        (block $done_i
          (loop $loop_i
            (br_if $done_i (i32.ge_s (local.get $i) (local.get $n)))
            (local.set $curOff (i32.add (i32.const 0xB000) (i32.mul (local.get $i) (i32.const 72))))
            (memory.copy (i32.const 0x0240) (local.get $curOff) (i32.const 72))
            (local.set $curDist (f64.load (i32.const 0x0270)))
            (local.set $j (i32.sub (local.get $i) (i32.const 1)))
            (block $done_j
              (loop $loop_j
                (br_if $done_j (i32.lt_s (local.get $j) (i32.const 0)))
                (local.set $prevOff (i32.add (i32.const 0xB000) (i32.mul (local.get $j) (i32.const 72))))
                (br_if $done_j (f64.le (f64.load offset=48 (local.get $prevOff)) (local.get $curDist)))
                (memory.copy (i32.add (local.get $prevOff) (i32.const 72)) (local.get $prevOff) (i32.const 72))
                (local.set $j (i32.sub (local.get $j) (i32.const 1)))
                (br $loop_j)
              )
            )
            (memory.copy (i32.add (i32.const 0xB000) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 72))) (i32.const 0x0240) (i32.const 72))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $loop_i)
          )
        )
        (global.set $gCount (local.get $capInt))
      )
    )
  )

  (func $enter_dist_search
    (local $baseLodC f64) (local $baseDist f64) (local $rimDist f64)
    (local.set $baseLodC (call $cfg (i32.const 12)))
    (local.set $baseDist (call $cfg (i32.const 13)))
    (global.set $gFloorLod (f64.min (local.get $baseLodC) (f64.const 3.5)))
    (global.set $gSearchHi (f64.max (f64.const 0.0) (local.get $baseDist)))
    (local.set $rimDist (f64.max (f64.const 0.0) (f64.sub (f64.abs (global.get $gCamU)) (global.get $gHalfW))))
    (global.set $gSearchLo (f64.min (global.get $gSearchHi) (f64.sqrt (f64.add (f64.mul (local.get $rimDist) (local.get $rimDist)) (f64.mul (global.get $gDz) (global.get $gDz))))))
    (global.set $gSearchStep (i32.const 0))
    (global.set $gSearchMid (f64.mul (f64.const 0.5) (f64.add (global.get $gSearchLo) (global.get $gSearchHi))))
    (global.set $gPhase (i32.const 3))
    (call $start_traverse (global.get $gFloorLod) (global.get $gSearchMid) (i32.const 1) (i32.const 1))
  )

  (func $drive_phases (result i32)
    (local $st i32) (local $cnt f64) (local $cap f64) (local $baseLodC f64) (local $baseDist f64) (local $isDist i32)

    (local.set $cap (call $cfg (i32.const 14)))
    (local.set $baseLodC (call $cfg (i32.const 12)))
    (local.set $baseDist (call $cfg (i32.const 13)))

    (loop $p_loop
      (local.set $st (call $run_traverse))
      (if (i32.ne (local.get $st) (i32.const 0)) (then (return (local.get $st))))

      (local.set $cnt (f64.convert_i32_s (global.get $gCount)))
      (if (i32.le_s (global.get $gPhase) (i32.const 1))
        (then
          (if (i32.eqz (global.get $gPhase))
            (then
              (if (f64.le (local.get $cnt) (local.get $cap))
                (then
                  (i32.store (i32.const 0x04) (global.get $gCount))
                  (i32.store (i32.const 0x00) (i32.const 0))
                  (return (i32.const 0))
                )
              )
              (if (f64.gt (local.get $baseLodC) (f64.const 3.5))
                (then
                  (global.set $gPhase (i32.const 1))
                  (call $start_traverse (f64.const 3.5) (local.get $baseDist) (i32.const 1) (i32.const 1))
                  (br $p_loop)
                )
              )
            )
            (else
              (if (f64.le (local.get $cnt) (local.get $cap))
                (then
                  (global.set $gSearchLo (f64.const 3.5))
                  (global.set $gSearchHi (local.get $baseLodC))
                  (global.set $gSearchStep (i32.const 0))
                  (global.set $gSearchMid (f64.mul (f64.const 0.5) (f64.add (global.get $gSearchLo) (global.get $gSearchHi))))
                  (global.set $gPhase (i32.const 2))
                  (call $start_traverse (global.get $gSearchMid) (local.get $baseDist) (i32.const 1) (i32.const 1))
                  (br $p_loop)
                )
              )
            )
          )
          (call $enter_dist_search)
          (br $p_loop)
        )
      )

      (if (i32.le_s (global.get $gPhase) (i32.const 3))
        (then
          (local.set $isDist (i32.eq (global.get $gPhase) (i32.const 3)))
          (if (f64.le (local.get $cnt) (local.get $cap))
            (then (global.set $gSearchLo (global.get $gSearchMid)))
            (else (global.set $gSearchHi (global.get $gSearchMid)))
          )
          (global.set $gSearchStep (i32.add (global.get $gSearchStep) (i32.const 1)))
          (if (i32.lt_s (global.get $gSearchStep) (select (i32.const 16) (i32.const 6) (local.get $isDist)))
            (then
              (global.set $gSearchMid (f64.mul (f64.const 0.5) (f64.add (global.get $gSearchLo) (global.get $gSearchHi))))
              (call $start_traverse
                (select (global.get $gFloorLod) (global.get $gSearchMid) (local.get $isDist))
                (select (global.get $gSearchMid) (local.get $baseDist) (local.get $isDist))
                (i32.const 1) (i32.const 1)
              )
              (br $p_loop)
            )
          )
          (global.set $gPhase (select (i32.const 5) (i32.const 4) (local.get $isDist)))
          (call $start_traverse
            (select (global.get $gFloorLod) (global.get $gSearchLo) (local.get $isDist))
            (select (global.get $gSearchLo) (local.get $baseDist) (local.get $isDist))
            (i32.const 0) (i32.const 0)
          )
          (br $p_loop)
        )
      )

      (if (i32.eq (global.get $gPhase) (i32.const 5)) (then (call $sort_and_clamp_cap)))
      (i32.store (i32.const 0x04) (global.get $gCount))
      (i32.store (i32.const 0x00) (i32.const 0))
      (return (i32.const 0))
    )
    (i32.const 0)
  )

  (func (export "select_begin") (result i32)
    (local $flags i32)
    (local.set $flags (i32.trunc_sat_f64_s (call $cfg (i32.const 25))))
    (global.set $gFlags (local.get $flags))
    (if (i32.and (local.get $flags) (i32.const 2))
      (then (memory.fill (i32.const 0x1000) (i32.const 0) (i32.const 1024)))
    )
    (global.set $gC (call $cfg (i32.const 0)))
    (global.set $gR (call $cfg (i32.const 1)))
    (global.set $gHalfW (call $cfg (i32.const 2)))
    (global.set $gCamTs0 (call $cfg (i32.const 3)))
    (global.set $gCamS (call $cfg (i32.const 4)))
    (global.set $gCamU (call $cfg (i32.const 5)))
    (global.set $gCamH (call $cfg (i32.const 6)))
    (global.set $gDz (call $cfg (i32.const 7)))
    (global.set $gPhase (i32.const 0))

    (call $start_traverse
      (call $cfg (i32.const 12))
      (call $cfg (i32.const 13))
      (i32.const 0)
      (i32.shr_u (i32.and (local.get $flags) (i32.const 8)) (i32.const 3))
    )
    (call $drive_phases)
  )

  (func (export "select_resume") (param $hasBounds i32) (param $minH f64) (param $maxH f64) (result i32)
    (local $l i32) (local $ts f64) (local $tu f64) (local $h i32) (local $h8 i32)
    (local.set $l (i32.load (i32.const 0x08)))
    (local.set $ts (f64.load (i32.const 0x10)))
    (local.set $tu (f64.load (i32.const 0x18)))
    (local.set $h (call $bc_hash (local.get $l) (local.get $ts) (local.get $tu)))
    (local.set $h8 (i32.shl (local.get $h) (i32.const 3)))
    (i32.store8 (i32.add (i32.const 0x1000) (local.get $h)) (i32.const 1))
    (i32.store8 (i32.add (i32.const 0x1400) (local.get $h)) (local.get $hasBounds))
    (i32.store (i32.add (i32.const 0x1800) (i32.shl (local.get $h) (i32.const 2))) (local.get $l))
    (f64.store (i32.add (i32.const 0x2800) (local.get $h8)) (local.get $ts))
    (f64.store (i32.add (i32.const 0x4800) (local.get $h8)) (local.get $tu))
    (f64.store (i32.add (i32.const 0x6800) (local.get $h8)) (local.get $minH))
    (f64.store (i32.add (i32.const 0x8800) (local.get $h8)) (local.get $maxH))
    (call $drive_phases)
  )
)

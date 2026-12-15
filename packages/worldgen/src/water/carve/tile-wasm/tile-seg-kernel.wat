;; Hand-written WebAssembly Text (WAT) tile segment-carve, contributor-combiner, and
;; water-finalizer kernel for `@arcward/worldgen`
;; (`packages/worldgen/src/water/carve/tile-wasm/tile-seg-kernel.wat`).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load), ZERO external
;; imports, static 9-page (576 KiB) linear memory (zero memory.grow), and 0-ULP IEEE-754 bit-exact
;; parity vs `carveInSet` (`water/carve/valley.ts`).
;;
;; Memory layout (9 static pages = 589,824 B):
;;        0 ..  35911 : BASE_H[4489]          (f64)  post-gully base heights
;;    35920 ..  36455 : COL_RS[67]            (f64)  current block relS
;;    36464 ..  36999 : ROW_RU[67]            (f64)  current block ru
;;    37008 ..  72919 : CUT[4489]             (f64)
;;    72928 .. 108839 : RAISE0[4489]          (f64)
;;   108848 .. 144759 : DAMP0[4489]           (f64)
;;   144768 .. 180679 : LAKE_WET[4489]        (f64)
;;   180688 .. 216599 : WET_SCORE[4489]       (f64)
;;   216608 .. 252519 : WET_SURF[4489]        (f64)
;;   252528 .. 288439 : WET_FLOW_S[4489]      (f64)
;;   288448 .. 324359 : WET_FLOW_U[4489]      (f64)
;;   324368 .. 328863 : HIT_CNT[4496]         (u8)
;;   328864 .. 333359 : WET_FLAGS[4496]       (u8)   bits: 0=wetSeg,1=faded,2=river,3=overflow,5=lakeWet,6=anyRaise
;;   333360 .. 351315 : OVERFLOW_LIST[4489]   (i32)
;;   351320 .. 369275 : OUT_HEIGHTS[4489]     (f32)
;;   369280 .. 386179 : OUT_WATER_SURF[4225]  (f32)
;;   386184 .. 394633 : OUT_WATER_FLOW[8450]  (i8)
;;   394640 .. 398864 : OUT_WATER_KIND[4225]  (u8)
;;   398872 .. 398903 : SUMMARY_F64[4]        (f64)  [0]=minH, [1]=maxH
;;   398912 .. 409151 : SEG_BUF[64 * 160 B]          batched active segments (10,240 B)
;;   409152 .. 545471 : LAKE_HITS[3408 * 40 B]       lake hit records from tile-gully-lake-kernel (136,320 B)
(module
  (memory (export "mem") 9 9)

  (func $lerp2 (param $a2 v128) (param $b2 v128) (param $t2 v128) (result v128)
    (local $d v128) (local $one v128) (local $nanMask v128) (local $res v128)
    (local.set $one (f64x2.splat (f64.const 1)))
    (local.set $d (f64x2.sub (local.get $b2) (local.get $a2)))
    (local.set $res
      (v128.bitselect
        (f64x2.add (local.get $a2) (f64x2.mul (local.get $d) (local.get $t2)))
        (f64x2.sub (local.get $b2) (f64x2.mul (local.get $d) (f64x2.sub (local.get $one) (local.get $t2))))
        (f64x2.lt (local.get $t2) (f64x2.splat (f64.const 0.5)))))
    (local.set $nanMask (f64x2.ne (f64x2.sub (local.get $d) (local.get $d)) (f64x2.splat (f64.const 0))))
    (if (v128.any_true (local.get $nanMask))
      (then
        (local.set $res
          (v128.bitselect
            (f64x2.add
              (f64x2.mul (f64x2.sub (local.get $one) (local.get $t2)) (local.get $a2))
              (f64x2.mul (local.get $t2) (local.get $b2)))
            (local.get $res)
            (local.get $nanMask)))))
    (local.get $res))

  (func $smoothstep2 (param $e0 v128) (param $e1 v128) (param $x v128) (result v128)
    (local $t v128) (local $zero v128) (local $one v128) (local $poly v128)
    (local.set $zero (f64x2.splat (f64.const 0)))
    (local.set $one (f64x2.splat (f64.const 1)))
    (local.set $t (f64x2.div (f64x2.sub (local.get $x) (local.get $e0)) (f64x2.sub (local.get $e1) (local.get $e0))))
    (local.set $poly
      (f64x2.mul (f64x2.mul (local.get $t) (local.get $t))
        (f64x2.sub (f64x2.splat (f64.const 3)) (f64x2.mul (f64x2.splat (f64.const 2)) (local.get $t)))))
    (v128.bitselect (local.get $zero)
      (v128.bitselect (local.get $one) (local.get $poly) (f64x2.ge (local.get $t) (local.get $one)))
      (f64x2.le (local.get $t) (local.get $zero))))

  (func $addContrib (param $idx i32) (param $cut f64) (param $raise f64) (param $damp f64)
    (local $cnt i32) (local $off8 i32) (local $isNT i32)
    (local $omd f64) (local $prevR f64) (local $prevD f64) (local $nr0 f64) (local $nr1 f64)
    (local.set $cnt (i32.load8_u offset=324368 (local.get $idx)))
    (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
    (local.set $omd (f64.sub (f64.const 1) (local.get $damp)))
    (local.set $isNT (i32.and (f64.gt (local.get $omd) (f64.const 0)) (f64.lt (local.get $omd) (f64.const 1))))
    (if (i32.eqz (local.get $cnt))
      (then
        (f64.store offset=37008 (local.get $off8) (local.get $cut))
        (f64.store offset=72928 (local.get $off8) (local.get $raise))
        (f64.store offset=108848 (local.get $off8) (local.get $omd))
        (i32.store8 offset=324368 (local.get $idx) (i32.add (i32.const 1) (local.get $isNT)))
        (return)))
    (if (f64.gt (local.get $cut) (f64.load offset=37008 (local.get $off8)))
      (then (f64.store offset=37008 (local.get $off8) (local.get $cut))))
    (local.set $prevR (f64.load offset=72928 (local.get $off8)))
    (local.set $prevD (f64.load offset=108848 (local.get $off8)))
    (local.set $nr0
      (if (result f64) (f64.gt (local.get $prevR) (f64.const 0))
        (then (f64.mul (local.get $prevR) (local.get $omd)))
        (else (f64.const 0))))
    (local.set $nr1 (f64.const 0))
    (if (i32.and (f64.gt (local.get $raise) (f64.const 0)) (f64.gt (local.get $prevD) (f64.const 0)))
      (then
        (if (i32.ge_u (local.get $cnt) (i32.const 3))
          (then
            (i32.store8 offset=328864 (local.get $idx)
              (i32.or (i32.load8_u offset=328864 (local.get $idx)) (i32.const 8))))
          (else
            (local.set $nr1 (f64.mul (local.get $raise) (local.get $prevD)))))))
    (f64.store offset=72928 (local.get $off8)
      (if (result f64) (f64.gt (local.get $nr1) (local.get $nr0))
        (then (local.get $nr1))
        (else (local.get $nr0))))
    (f64.store offset=108848 (local.get $off8) (f64.mul (local.get $prevD) (local.get $omd)))
    (if (i32.and (local.get $isNT) (i32.lt_u (local.get $cnt) (i32.const 3)))
      (then (i32.store8 offset=324368 (local.get $idx) (i32.add (local.get $cnt) (i32.const 1))))))

  (func $quantiseFlow (param $mps f64) (result i32)
    (local $q f64) (local $fl f64)
    (if (f64.eq (local.get $mps) (f64.const 0)) (then (return (i32.const 0))))
    (local.set $q (f64.div (local.get $mps) (f64.const 0.05)))
    (if (f64.ne (local.get $q) (local.get $q)) (then (return (i32.const 0))))
    (if (f64.ge (local.get $q) (f64.const 127)) (then (return (i32.const 127))))
    (if (f64.le (local.get $q) (f64.const -127)) (then (return (i32.const -127))))
    (local.set $fl (f64.floor (local.get $q)))
    (if (f64.ge (f64.sub (local.get $q) (local.get $fl)) (f64.const 0.5))
      (then (local.set $fl (f64.add (local.get $fl) (f64.const 1)))))
    (i32.trunc_f64_s (local.get $fl)))

  (func (export "resetCarveBuffers")
    (local $off i32)
    (local.set $off (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_u (local.get $off) (i32.const 8992)))
        (i64.store offset=324368 (local.get $off) (i64.const 0))
        (local.set $off (i32.add (local.get $off) (i32.const 8)))
        (br $lp))))

  ;; Merge `count` lake hit records copied into LAKE_HITS[0..count) (40 B each).
  (func (export "applyLakeHits") (param $count i32)
    (local $i i32) (local $hb i32) (local $idx i32) (local $off8 i32) (local $flags i32) (local $lvl f64)
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $hb (i32.add (i32.const 409152) (i32.mul (local.get $i) (i32.const 40))))
        (local.set $idx (i32.load offset=0 (local.get $hb)))
        (call $addContrib
          (local.get $idx)
          (f64.load offset=8 (local.get $hb))
          (f64.load offset=16 (local.get $hb))
          (f64.load offset=24 (local.get $hb)))
        (if (i32.load offset=4 (local.get $hb))
          (then
            (local.set $flags (i32.load8_u offset=328864 (local.get $idx)))
            (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $lvl (f64.load offset=32 (local.get $hb)))
            (if (i32.or (i32.eqz (i32.and (local.get $flags) (i32.const 32)))
                        (f64.gt (local.get $lvl) (f64.load offset=144768 (local.get $off8))))
              (then
                (f64.store offset=144768 (local.get $off8) (local.get $lvl))
                (i32.store8 offset=328864 (local.get $idx) (i32.or (local.get $flags) (i32.const 32)))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp))))

  (func $commitCol
    (param $r i32) (param $c i32) (param $idx i32)
    (param $cut f64) (param $raise f64) (param $damp f64)
    (param $d f64) (param $hw f64) (param $t f64) (param $S f64) (param $fade f64)
    (param $sb i32) (param $dx f64) (param $dy f64) (param $len f64) (param $sFlags i32)
    (local $off8 i32) (local $score f64) (local $wFlags i32) (local $v f64) (local $va f64) (local $vb f64)
    (local $ux f64) (local $uy f64) (local $fdx f64) (local $fdy f64)
    (local $w f64) (local $q f64) (local $slope f64) (local $tx f64) (local $ty f64) (local $tl f64)

    (call $addContrib (local.get $idx) (local.get $cut) (local.get $raise) (local.get $damp))
    (if (i32.and
          (i32.and (i32.ge_s (local.get $r) (i32.const 1)) (i32.le_s (local.get $r) (i32.const 65)))
          (i32.and (i32.ge_s (local.get $c) (i32.const 1)) (i32.le_s (local.get $c) (i32.const 65))))
      (then
        (if (i32.and (f64.lt (local.get $d) (local.get $hw)) (i32.eqz (i32.and (local.get $sFlags) (i32.const 4))))
          (then
            (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $score (f64.div (local.get $d) (local.get $hw)))
            (local.set $wFlags (i32.load8_u offset=328864 (local.get $idx)))
            (if (i32.or (i32.eqz (i32.and (local.get $wFlags) (i32.const 1)))
                        (f64.lt (local.get $score) (f64.load offset=180688 (local.get $off8))))
              (then
                (f64.store offset=180688 (local.get $off8) (local.get $score))
                (f64.store offset=216608 (local.get $off8) (local.get $S))
                (local.set $va (f64.load offset=80 (local.get $sb)))
                (local.set $vb (f64.load offset=88 (local.get $sb)))
                (local.set $v
                  (if (result f64) (f64.lt (local.get $t) (f64.const 0.5))
                    (then (f64.add (local.get $va) (f64.mul (f64.sub (local.get $vb) (local.get $va)) (local.get $t))))
                    (else (f64.sub (local.get $vb) (f64.mul (f64.sub (local.get $vb) (local.get $va)) (f64.sub (f64.const 1) (local.get $t)))))))
                (local.set $ux (f64.div (local.get $dx) (local.get $len)))
                (local.set $uy (f64.div (local.get $dy) (local.get $len)))
                (local.set $fdx (local.get $ux))
                (local.set $fdy (local.get $uy))
                (if (i32.and (f64.gt (local.get $t) (f64.const 0)) (f64.lt (local.get $t) (f64.const 1)))
                  (then
                    (local.set $w (f64.mul (local.get $t) (f64.sub (f64.const 1) (local.get $t))))
                    (local.set $q (f64.sub (f64.const 1) (f64.mul (f64.const 2) (local.get $t))))
                    (local.set $slope
                      (f64.add
                        (f64.mul (f64.mul (f64.load offset=104 (local.get $sb)) (f64.const 4)) (local.get $q))
                        (f64.mul (f64.mul (f64.load offset=112 (local.get $sb)) (f64.const 10.392))
                          (f64.sub (f64.mul (local.get $q) (local.get $q)) (f64.mul (f64.const 2) (local.get $w))))))
                    (local.set $tx (f64.sub (f64.mul (local.get $len) (local.get $ux)) (f64.mul (local.get $slope) (local.get $uy))))
                    (local.set $ty (f64.add (f64.mul (local.get $len) (local.get $uy)) (f64.mul (local.get $slope) (local.get $ux))))
                    (local.set $tl (f64.sqrt (f64.add (f64.mul (local.get $tx) (local.get $tx)) (f64.mul (local.get $ty) (local.get $ty)))))
                    (if (f64.gt (local.get $tl) (f64.const 0))
                      (then
                        (local.set $fdx (f64.div (local.get $tx) (local.get $tl)))
                        (local.set $fdy (f64.div (local.get $ty) (local.get $tl)))))))
                (f64.store offset=252528 (local.get $off8) (f64.mul (local.get $fdx) (local.get $v)))
                (f64.store offset=288448 (local.get $off8) (f64.mul (local.get $fdy) (local.get $v)))
                (local.set $wFlags (i32.or (i32.and (local.get $wFlags) (i32.const 0xf8)) (i32.const 1)))
                (if (f64.ge (local.get $fade) (f64.const 0.5))
                  (then (local.set $wFlags (i32.or (local.get $wFlags) (i32.const 2)))))
                (if (i32.and (local.get $sFlags) (i32.const 1))
                  (then (local.set $wFlags (i32.or (local.get $wFlags) (i32.const 4)))))
                (i32.store8 offset=328864 (local.get $idx) (local.get $wFlags)))))))))

  (func (export "applySegments") (param $count i32)
    (local $si i32) (local $sb i32)
    (local $ax f64) (local $ay f64) (local $dx f64) (local $dy f64)
    (local $ha f64) (local $hb f64) (local $sa f64) (local $sbV f64)
    (local $da f64) (local $db f64) (local $valley f64) (local $reach f64)
    (local $minXr f64) (local $maxXr f64) (local $minYr f64) (local $maxYr f64)
    (local $len2 f64) (local $len f64)
    (local $c0 i32) (local $c1 i32) (local $r0 i32) (local $r1 i32) (local $sFlags i32)
    (local $r i32) (local $c i32) (local $rowBase i32) (local $idx i32)
    (local $py f64) (local $ey f64)
    (local $zero2 v128) (local $half2 v128) (local $one2 v128) (local $two2 v128) (local $allMask v128) (local $lane0Mask v128)
    (local $ax2 v128) (local $dx2 v128) (local $dy2 v128) (local $len2_2 v128) (local $len2v v128)
    (local $minXr2 v128) (local $maxXr2 v128)
    (local $ha2 v128) (local $hb2 v128) (local $sa2 v128) (local $sb2 v128) (local $da2 v128) (local $db2 v128)
    (local $valley2 v128) (local $m1_4_2 v128) (local $m2_k_2 v128)
    (local $pySq2 v128) (local $pyDy2 v128) (local $dxPy2 v128) (local $eySq2 v128)
    (local $px2 v128) (local $inBoxMask v128) (local $along2 v128)
    (local $mLe0 v128) (local $mGe1 v128) (local $mMid v128)
    (local $t2 v128) (local $d2 v128) (local $w2 v128) (local $q2 v128) (local $ex2 v128)
    (local $hw2 v128) (local $plat2 v128) (local $skipMask v128) (local $activeMask v128)
    (local $S2 v128) (local $D2 v128) (local $fade2 v128) (local $V2 v128) (local $mLtHw v128)
    (local $r0v2 v128) (local $tw2 v128) (local $b2 v128) (local $h2 v128) (local $fadeMask v128)
    (local $dGtHw v128) (local $x2 v128) (local $platEx2 v128) (local $lev2 v128)
    (local $bw2 v128) (local $cut2 v128) (local $raise2 v128) (local $damp2 v128)

    (local.set $zero2 (f64x2.splat (f64.const 0)))
    (local.set $half2 (f64x2.splat (f64.const 0.5)))
    (local.set $one2 (f64x2.splat (f64.const 1)))
    (local.set $two2 (f64x2.splat (f64.const 2)))
    (local.set $allMask (i64x2.splat (i64.const -1)))
    (local.set $lane0Mask (i64x2.replace_lane 1 (local.get $allMask) (i64.const 0)))

    (local.set $si (i32.const 0))
    (block $sDone
      (loop $sLoop
        (br_if $sDone (i32.ge_s (local.get $si) (local.get $count)))
        (local.set $sb (i32.add (i32.const 398912) (i32.mul (local.get $si) (i32.const 160))))
        (block $nextSeg
          (local.set $ax (f64.load offset=0 (local.get $sb)))
          (local.set $ay (f64.load offset=8 (local.get $sb)))
          (local.set $dx (f64.sub (f64.load offset=16 (local.get $sb)) (local.get $ax)))
          (local.set $dy (f64.sub (f64.load offset=24 (local.get $sb)) (local.get $ay)))
          (local.set $len2 (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
          (br_if $nextSeg (f64.eq (local.get $len2) (f64.const 0)))
          (local.set $len (f64.sqrt (local.get $len2)))
          (local.set $sa (f64.load offset=32 (local.get $sb)))
          (local.set $sbV (f64.load offset=40 (local.get $sb)))
          (local.set $ha (f64.load offset=48 (local.get $sb)))
          (local.set $hb (f64.load offset=56 (local.get $sb)))
          (local.set $da (f64.load offset=64 (local.get $sb)))
          (local.set $db (f64.load offset=72 (local.get $sb)))
          (local.set $valley (f64.load offset=96 (local.get $sb)))
          (local.set $reach (f64.load offset=120 (local.get $sb)))
          (local.set $c0 (i32.load offset=128 (local.get $sb)))
          (local.set $c1 (i32.load offset=132 (local.get $sb)))
          (local.set $r0 (i32.load offset=136 (local.get $sb)))
          (local.set $r1 (i32.load offset=140 (local.get $sb)))
          (local.set $sFlags (i32.load offset=144 (local.get $sb)))
          (local.set $minXr (f64.sub (f64.min (local.get $dx) (f64.const 0)) (local.get $reach)))
          (local.set $maxXr (f64.add (f64.max (local.get $dx) (f64.const 0)) (local.get $reach)))
          (local.set $minYr (f64.sub (f64.min (local.get $dy) (f64.const 0)) (local.get $reach)))
          (local.set $maxYr (f64.add (f64.max (local.get $dy) (f64.const 0)) (local.get $reach)))

          (local.set $ax2 (f64x2.splat (local.get $ax)))
          (local.set $dx2 (f64x2.splat (local.get $dx)))
          (local.set $dy2 (f64x2.splat (local.get $dy)))
          (local.set $len2_2 (f64x2.splat (local.get $len2)))
          (local.set $len2v (f64x2.splat (local.get $len)))
          (local.set $minXr2 (f64x2.splat (local.get $minXr)))
          (local.set $maxXr2 (f64x2.splat (local.get $maxXr)))
          (local.set $ha2 (f64x2.splat (local.get $ha)))
          (local.set $hb2 (f64x2.splat (local.get $hb)))
          (local.set $sa2 (f64x2.splat (local.get $sa)))
          (local.set $sb2 (f64x2.splat (local.get $sbV)))
          (local.set $da2 (f64x2.splat (local.get $da)))
          (local.set $db2 (f64x2.splat (local.get $db)))
          (local.set $valley2 (f64x2.splat (local.get $valley)))
          (local.set $m1_4_2 (f64x2.splat (f64.mul (f64.load offset=104 (local.get $sb)) (f64.const 4))))
          (local.set $m2_k_2 (f64x2.splat (f64.mul (f64.load offset=112 (local.get $sb)) (f64.const 10.392))))

          (local.set $r (local.get $r0))
          (block $rDone
            (loop $rLoop
              (br_if $rDone (i32.gt_s (local.get $r) (local.get $r1)))
              (local.set $py (f64.sub (f64.load offset=36464 (i32.shl (local.get $r) (i32.const 3))) (local.get $ay)))
              (if (i32.and (f64.ge (local.get $py) (local.get $minYr)) (f64.le (local.get $py) (local.get $maxYr)))
                (then
                  (local.set $rowBase (i32.mul (local.get $r) (i32.const 67)))
                  (local.set $pySq2 (f64x2.splat (f64.mul (local.get $py) (local.get $py))))
                  (local.set $pyDy2 (f64x2.splat (f64.mul (local.get $py) (local.get $dy))))
                  (local.set $dxPy2 (f64x2.splat (f64.mul (local.get $dx) (local.get $py))))
                  (local.set $ey (f64.sub (local.get $py) (local.get $dy)))
                  (local.set $eySq2 (f64x2.splat (f64.mul (local.get $ey) (local.get $ey))))

                  (local.set $c (local.get $c0))
                  (block $cDone
                    (loop $cLoop
                      (br_if $cDone (i32.gt_s (local.get $c) (local.get $c1)))
                      ;; Safe unconditional 16 B load: COL_RS[67] ends at 36455 with 8 B padding before ROW_RU at 36464.
                      (local.set $px2
                        (f64x2.sub (v128.load offset=35920 (i32.shl (local.get $c) (i32.const 3))) (local.get $ax2)))
                      (local.set $inBoxMask
                        (v128.and
                          (v128.and (f64x2.ge (local.get $px2) (local.get $minXr2)) (f64x2.le (local.get $px2) (local.get $maxXr2)))
                          (select (local.get $allMask) (local.get $lane0Mask) (i32.lt_s (local.get $c) (local.get $c1)))))

                      (if (v128.any_true (local.get $inBoxMask))
                        (then
                          (local.set $along2
                            (f64x2.div
                              (f64x2.add (f64x2.mul (local.get $px2) (local.get $dx2)) (local.get $pyDy2))
                              (local.get $len2_2)))
                          (local.set $mLe0 (f64x2.le (local.get $along2) (local.get $zero2)))
                          (local.set $mGe1 (f64x2.ge (local.get $along2) (local.get $one2)))
                          (local.set $mMid (v128.not (v128.or (local.get $mLe0) (local.get $mGe1))))
                          (local.set $t2
                            (v128.bitselect (local.get $zero2)
                              (v128.bitselect (local.get $one2) (local.get $along2) (local.get $mGe1))
                              (local.get $mLe0)))
                          (local.set $d2 (local.get $zero2))
                          (if (v128.any_true (local.get $mMid))
                            (then
                              (local.set $w2 (f64x2.mul (local.get $along2) (f64x2.sub (local.get $one2) (local.get $along2))))
                              (local.set $q2 (f64x2.sub (local.get $one2) (f64x2.mul (local.get $two2) (local.get $along2))))
                              (local.set $d2
                                (f64x2.abs
                                  (f64x2.sub
                                    (f64x2.div
                                      (f64x2.sub (local.get $dxPy2) (f64x2.mul (local.get $dy2) (local.get $px2)))
                                      (local.get $len2v))
                                    (f64x2.add
                                      (f64x2.mul (local.get $m1_4_2) (local.get $w2))
                                      (f64x2.mul (f64x2.mul (local.get $m2_k_2) (local.get $w2)) (local.get $q2))))))))
                          (if (v128.any_true (local.get $mLe0))
                            (then
                              (local.set $d2
                                (v128.bitselect
                                  (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $px2) (local.get $px2)) (local.get $pySq2)))
                                  (local.get $d2)
                                  (local.get $mLe0)))))
                          (if (v128.any_true (local.get $mGe1))
                            (then
                              (local.set $ex2 (f64x2.sub (local.get $px2) (local.get $dx2)))
                              (local.set $d2
                                (v128.bitselect
                                  (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $ex2) (local.get $ex2)) (local.get $eySq2)))
                                  (local.get $d2)
                                  (local.get $mGe1)))))

                          (local.set $hw2 (call $lerp2 (local.get $ha2) (local.get $hb2) (local.get $t2)))
                          (local.set $plat2 (f64x2.max (f64x2.mul (local.get $hw2) (local.get $half2)) (local.get $one2)))
                          (local.set $skipMask
                            (v128.and
                              (f64x2.ge (local.get $d2) (local.get $valley2))
                              (f64x2.ge (local.get $d2)
                                (f64x2.add (f64x2.add (local.get $hw2) (local.get $plat2)) (f64x2.splat (f64.const 20))))))
                          (local.set $activeMask (v128.andnot (local.get $inBoxMask) (local.get $skipMask)))

                          (if (v128.any_true (local.get $activeMask))
                            (then
                              (local.set $S2 (call $lerp2 (local.get $sa2) (local.get $sb2) (local.get $t2)))
                              (local.set $D2 (call $lerp2 (local.get $da2) (local.get $db2) (local.get $t2)))
                              (local.set $fade2
                                (if (result v128) (i32.and (local.get $sFlags) (i32.const 8))
                                  (then (call $smoothstep2 (f64x2.splat (f64.const 0.3)) (f64x2.splat (f64.const 0.55)) (local.get $t2)))
                                  (else
                                    (if (result v128) (i32.and (local.get $sFlags) (i32.const 16))
                                      (then (f64x2.sub (local.get $one2) (call $smoothstep2 (f64x2.splat (f64.const 0.45)) (f64x2.splat (f64.const 0.7)) (local.get $t2))))
                                      (else (local.get $zero2))))))

                              (local.set $mLtHw (f64x2.lt (local.get $d2) (local.get $hw2)))
                              (local.set $V2 (f64x2.add (local.get $S2) (f64x2.mul (f64x2.splat (f64.const 0.08)) (f64x2.sub (local.get $d2) (local.get $hw2)))))
                              (if (v128.any_true (local.get $mLtHw))
                                (then
                                  (local.set $x2 (f64x2.div (local.get $d2) (local.get $hw2)))
                                  (local.set $V2
                                    (v128.bitselect
                                      (f64x2.sub (local.get $S2) (f64x2.mul (local.get $D2) (f64x2.sub (local.get $one2) (f64x2.mul (local.get $x2) (local.get $x2)))))
                                      (local.get $V2)
                                      (local.get $mLtHw)))))

                              (local.set $r0v2 (f64x2.add (local.get $hw2) (f64x2.mul (f64x2.splat (f64.const 0.15)) (f64x2.sub (local.get $valley2) (local.get $hw2)))))
                              (local.set $tw2
                                (v128.bitselect
                                  (call $smoothstep2 (local.get $r0v2) (local.get $valley2) (local.get $d2))
                                  (v128.bitselect (local.get $one2) (local.get $zero2) (f64x2.ge (local.get $d2) (local.get $valley2)))
                                  (f64x2.gt (local.get $valley2) (local.get $r0v2))))

                              (local.set $idx (i32.add (local.get $rowBase) (local.get $c)))
                              ;; Safe unconditional 16 B load: BASE_H[4489] ends at 35911 with 8 B padding before COL_RS at 35920.
                              (local.set $b2 (v128.load offset=0 (i32.shl (local.get $idx) (i32.const 3))))
                              (local.set $h2
                                (v128.bitselect
                                  (local.get $b2)
                                  (f64x2.add (local.get $V2) (f64x2.mul (f64x2.sub (local.get $b2) (local.get $V2)) (local.get $tw2)))
                                  (f64x2.ge (local.get $tw2) (local.get $one2))))

                              (local.set $fadeMask (v128.and (f64x2.gt (local.get $fade2) (local.get $zero2)) (f64x2.gt (local.get $h2) (local.get $b2))))
                              (if (v128.any_true (local.get $fadeMask))
                                (then
                                  (local.set $h2
                                    (v128.bitselect
                                      (f64x2.sub (local.get $h2) (f64x2.mul (f64x2.sub (local.get $h2) (local.get $b2)) (local.get $fade2)))
                                      (local.get $h2)
                                      (local.get $fadeMask)))))

                              (local.set $dGtHw (f64x2.gt (local.get $d2) (local.get $hw2)))
                              (if (v128.any_true (local.get $dGtHw))
                                (then
                                  (local.set $x2 (f64x2.sub (local.get $d2) (local.get $hw2)))
                                  (local.set $platEx2
                                    (v128.bitselect (f64x2.sub (local.get $x2) (local.get $plat2)) (local.get $zero2) (f64x2.gt (local.get $x2) (local.get $plat2))))
                                  (local.set $lev2
                                    (f64x2.sub
                                      (f64x2.sub
                                        (f64x2.add (local.get $S2) (f64x2.min (f64x2.mul (f64x2.splat (f64.const 0.8)) (local.get $x2)) (f64x2.splat (f64.const 0.3))))
                                        (f64x2.mul (f64x2.splat (f64.const 0.6)) (local.get $platEx2)))
                                      (f64x2.mul (f64x2.splat (f64.const 1e5))
                                        (call $smoothstep2 (f64x2.add (local.get $plat2) (f64x2.splat (f64.const 10))) (f64x2.add (local.get $plat2) (f64x2.splat (f64.const 20))) (local.get $x2)))))
                                  (if (v128.any_true (f64x2.gt (local.get $fade2) (local.get $zero2)))
                                    (then
                                      (local.set $lev2
                                        (v128.bitselect
                                          (f64x2.sub (local.get $lev2) (f64x2.mul (f64x2.splat (f64.const 1e5)) (local.get $fade2)))
                                          (local.get $lev2)
                                          (f64x2.gt (local.get $fade2) (local.get $zero2))))))
                                  (local.set $h2
                                    (v128.bitselect (local.get $lev2) (local.get $h2) (v128.and (local.get $dGtHw) (f64x2.gt (local.get $lev2) (local.get $h2)))))))

                              (local.set $bw2 (f64x2.max (f64x2.mul (local.get $half2) (local.get $hw2)) (local.get $two2)))
                              (local.set $cut2 (v128.bitselect (f64x2.sub (local.get $b2) (local.get $h2)) (local.get $zero2) (f64x2.lt (local.get $h2) (local.get $b2))))
                              (local.set $raise2 (v128.bitselect (f64x2.sub (local.get $h2) (local.get $b2)) (local.get $zero2) (f64x2.gt (local.get $h2) (local.get $b2))))
                              (local.set $damp2
                                (v128.bitselect
                                  (local.get $one2)
                                  (f64x2.sub (local.get $one2) (call $smoothstep2 (local.get $hw2) (f64x2.add (local.get $hw2) (local.get $bw2)) (local.get $d2)))
                                  (local.get $mLtHw)))
                              (if (v128.any_true (f64x2.gt (local.get $fade2) (local.get $zero2)))
                                (then
                                  (local.set $damp2
                                    (v128.bitselect
                                      (f64x2.mul (local.get $damp2) (f64x2.sub (local.get $one2) (local.get $fade2)))
                                      (local.get $damp2)
                                      (f64x2.gt (local.get $fade2) (local.get $zero2))))))

                              (if (i64.ne (i64x2.extract_lane 0 (local.get $activeMask)) (i64.const 0))
                                (then
                                  (call $commitCol (local.get $r) (local.get $c) (local.get $idx)
                                    (f64x2.extract_lane 0 (local.get $cut2))
                                    (f64x2.extract_lane 0 (local.get $raise2))
                                    (f64x2.extract_lane 0 (local.get $damp2))
                                    (f64x2.extract_lane 0 (local.get $d2))
                                    (f64x2.extract_lane 0 (local.get $hw2))
                                    (f64x2.extract_lane 0 (local.get $t2))
                                    (f64x2.extract_lane 0 (local.get $S2))
                                    (f64x2.extract_lane 0 (local.get $fade2))
                                    (local.get $sb) (local.get $dx) (local.get $dy) (local.get $len) (local.get $sFlags))))
                              (if (i64.ne (i64x2.extract_lane 1 (local.get $activeMask)) (i64.const 0))
                                (then
                                  (call $commitCol (local.get $r) (i32.add (local.get $c) (i32.const 1)) (i32.add (local.get $idx) (i32.const 1))
                                    (f64x2.extract_lane 1 (local.get $cut2))
                                    (f64x2.extract_lane 1 (local.get $raise2))
                                    (f64x2.extract_lane 1 (local.get $damp2))
                                    (f64x2.extract_lane 1 (local.get $d2))
                                    (f64x2.extract_lane 1 (local.get $hw2))
                                    (f64x2.extract_lane 1 (local.get $t2))
                                    (f64x2.extract_lane 1 (local.get $S2))
                                    (f64x2.extract_lane 1 (local.get $fade2))
                                    (local.get $sb) (local.get $dx) (local.get $dy) (local.get $len) (local.get $sFlags))))))))

                      (local.set $c (i32.add (local.get $c) (i32.const 2)))
                      (br $cLoop)))))
              (local.set $r (i32.add (local.get $r) (i32.const 1)))
              (br $rLoop))))
        (local.set $si (i32.add (local.get $si) (i32.const 1)))
        (br $sLoop))))

  (func (export "finalizeFull") (param $waterLevelM f64) (result i32)
    (local $r i32) (local $c i32) (local $idx i32) (local $off8 i32) (local $m i32)
    (local $cnt i32) (local $flags i32) (local $b f64) (local $cut f64) (local $raise f64) (local $out f64)
    (local $hf f32) (local $h64 f64) (local $minH f64) (local $maxH f64)
    (local $anyWater i32) (local $ovCount i32) (local $lakeWet f64) (local $still i32) (local $surf f64)
    (local $wl32 f32) (local $nan32 f32) (local $fs f64) (local $fu f64)

    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))
    (local.set $anyWater (i32.const 0))
    (local.set $ovCount (i32.const 0))
    (local.set $wl32 (f32.demote_f64 (local.get $waterLevelM)))
    (local.set $nan32 (f32.const nan))
    (local.set $idx (i32.const 0))
    (local.set $m (i32.const 0))

    (local.set $r (i32.const 0))
    (block $rDone
      (loop $rLoop
        (br_if $rDone (i32.ge_u (local.get $r) (i32.const 67)))
        (local.set $c (i32.const 0))
        (block $cDone
          (loop $cLoop
            (br_if $cDone (i32.ge_u (local.get $c) (i32.const 67)))
            (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
            (local.set $b (f64.load offset=0 (local.get $off8)))
            (local.set $cnt (i32.load8_u offset=324368 (local.get $idx)))
            (local.set $flags (i32.load8_u offset=328864 (local.get $idx)))
            (local.set $out (local.get $b))
            (if (local.get $cnt)
              (then
                (if (i32.and (local.get $flags) (i32.const 8))
                  (then
                    (i32.store offset=333360 (i32.shl (local.get $ovCount) (i32.const 2)) (local.get $idx))
                    (local.set $ovCount (i32.add (local.get $ovCount) (i32.const 1))))
                  (else
                    (local.set $cut (f64.load offset=37008 (local.get $off8)))
                    (local.set $raise (f64.load offset=72928 (local.get $off8)))
                    (if (i32.or (f64.gt (local.get $cut) (f64.const 0)) (f64.gt (local.get $raise) (f64.const 0)))
                      (then (local.set $out (f64.add (f64.sub (local.get $b) (local.get $cut)) (local.get $raise)))))))))
            (local.set $hf (f32.demote_f64 (local.get $out)))
            (f32.store offset=351320 (i32.shl (local.get $idx) (i32.const 2)) (local.get $hf))
            (local.set $h64 (f64.promote_f32 (local.get $hf)))
            (if (f64.lt (local.get $h64) (local.get $minH)) (then (local.set $minH (local.get $h64))))
            (if (f64.gt (local.get $h64) (local.get $maxH)) (then (local.set $maxH (local.get $h64))))

            (if (i32.and
                  (i32.and (i32.ge_u (local.get $r) (i32.const 1)) (i32.le_u (local.get $r) (i32.const 65)))
                  (i32.and (i32.ge_u (local.get $c) (i32.const 1)) (i32.le_u (local.get $c) (i32.const 65))))
              (then
                (i32.store16 offset=386184 (i32.shl (local.get $m) (i32.const 1)) (i32.const 0))
                (block $waterDone
                  (local.set $lakeWet
                    (if (result f64) (i32.and (local.get $flags) (i32.const 32))
                      (then (f64.load offset=144768 (local.get $off8)))
                      (else (f64.const nan))))
                  (local.set $still (i32.or (f64.lt (local.get $out) (local.get $lakeWet)) (f64.lt (local.get $out) (local.get $waterLevelM))))
                  (if (i32.and (i32.and (local.get $flags) (i32.const 1))
                               (i32.eqz (i32.and (i32.ne (i32.and (local.get $flags) (i32.const 2)) (i32.const 0)) (local.get $still))))
                    (then
                      (local.set $surf (f64.load offset=216608 (local.get $off8)))
                      (if (f64.lt (local.get $out) (local.get $surf))
                        (then
                          (i32.store8 offset=394640 (local.get $m)
                            (if (result i32) (i32.and (local.get $flags) (i32.const 4)) (then (i32.const 3)) (else (i32.const 4))))
                          (f32.store offset=369280 (i32.shl (local.get $m) (i32.const 2)) (f32.demote_f64 (local.get $surf)))
                          (local.set $fs (f64.load offset=252528 (local.get $off8)))
                          (local.set $fu (f64.load offset=288448 (local.get $off8)))
                          (if (f64.ne (local.get $fs) (f64.const 0))
                            (then (i32.store8 offset=386184 (i32.shl (local.get $m) (i32.const 1)) (call $quantiseFlow (local.get $fs)))))
                          (if (f64.ne (local.get $fu) (f64.const 0))
                            (then (i32.store8 offset=386185 (i32.shl (local.get $m) (i32.const 1)) (call $quantiseFlow (local.get $fu)))))
                          (local.set $anyWater (i32.const 1))
                          (br $waterDone)))))
                  (if (f64.lt (local.get $out) (local.get $lakeWet))
                    (then
                      (i32.store8 offset=394640 (local.get $m) (i32.const 2))
                      (f32.store offset=369280 (i32.shl (local.get $m) (i32.const 2)) (f32.demote_f64 (local.get $lakeWet)))
                      (local.set $anyWater (i32.const 1))
                      (br $waterDone)))
                  (if (f64.lt (local.get $out) (local.get $waterLevelM))
                    (then
                      (i32.store8 offset=394640 (local.get $m) (i32.const 1))
                      (f32.store offset=369280 (i32.shl (local.get $m) (i32.const 2)) (local.get $wl32))
                      (local.set $anyWater (i32.const 1))
                      (br $waterDone)))
                  (i32.store8 offset=394640 (local.get $m) (i32.const 0))
                  (f32.store offset=369280 (i32.shl (local.get $m) (i32.const 2)) (local.get $nan32)))
                (local.set $m (i32.add (local.get $m) (i32.const 1)))))

            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $c (i32.add (local.get $c) (i32.const 1)))
            (br $cLoop)))
        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br $rLoop)))
    (f64.store offset=398872 (i32.const 0) (local.get $minH))
    (f64.store offset=398880 (i32.const 0) (local.get $maxH))
    (i32.or (i32.shl (local.get $ovCount) (i32.const 1)) (local.get $anyWater)))
)

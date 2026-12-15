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

  (func $lerp (param $a f64) (param $b f64) (param $t f64) (result f64)
    (local $d f64)
    (local.set $d (f64.sub (local.get $b) (local.get $a)))
    (if (f64.ne (f64.sub (local.get $d) (local.get $d)) (f64.const 0))
      (then
        (return
          (f64.add
            (f64.mul (f64.sub (f64.const 1) (local.get $t)) (local.get $a))
            (f64.mul (local.get $t) (local.get $b))))))
    (if (result f64) (f64.lt (local.get $t) (f64.const 0.5))
      (then (f64.add (local.get $a) (f64.mul (local.get $d) (local.get $t))))
      (else (f64.sub (local.get $b) (f64.mul (local.get $d) (f64.sub (f64.const 1) (local.get $t)))))))

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0))))
    (if (f64.le (local.get $t) (f64.const 0)) (then (return (f64.const 0))))
    (if (f64.ge (local.get $t) (f64.const 1)) (then (return (f64.const 1))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $t)))))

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

  (func (export "applySegments") (param $count i32)
    (local $si i32) (local $sb i32)
    (local $ax f64) (local $ay f64) (local $dx f64) (local $dy f64)
    (local $sa f64) (local $sbV f64) (local $ha f64) (local $hb f64)
    (local $da f64) (local $db f64) (local $va f64) (local $vb f64)
    (local $valley f64) (local $m1 f64) (local $m2 f64) (local $reach f64)
    (local $minXr f64) (local $maxXr f64) (local $minYr f64) (local $maxYr f64)
    (local $len2 f64) (local $len f64) (local $ux f64) (local $uy f64)
    (local $c0 i32) (local $c1 i32) (local $r0 i32) (local $r1 i32) (local $sFlags i32)
    (local $r i32) (local $c i32) (local $rowBase i32) (local $idx i32) (local $off8 i32) (local $interior i32)
    (local $py f64) (local $px f64) (local $along f64) (local $t f64) (local $d f64)
    (local $ex f64) (local $ey f64) (local $w f64) (local $q f64) (local $hw f64) (local $plat f64)
    (local $S f64) (local $D f64) (local $fade f64) (local $V f64) (local $r0v f64) (local $tw f64)
    (local $b f64) (local $h f64) (local $x f64) (local $lev f64) (local $bw f64)
    (local $cut f64) (local $raise f64) (local $damp f64)
    (local $score f64) (local $wFlags i32) (local $v f64)
    (local $slope f64) (local $tx f64) (local $ty f64) (local $tl f64) (local $fdx f64) (local $fdy f64)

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
          (local.set $va (f64.load offset=80 (local.get $sb)))
          (local.set $vb (f64.load offset=88 (local.get $sb)))
          (local.set $valley (f64.load offset=96 (local.get $sb)))
          (local.set $m1 (f64.load offset=104 (local.get $sb)))
          (local.set $m2 (f64.load offset=112 (local.get $sb)))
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

          (local.set $r (local.get $r0))
          (block $rDone
            (loop $rLoop
              (br_if $rDone (i32.gt_s (local.get $r) (local.get $r1)))
              (local.set $py (f64.sub (f64.load offset=36464 (i32.shl (local.get $r) (i32.const 3))) (local.get $ay)))
              (if (i32.and (f64.ge (local.get $py) (local.get $minYr)) (f64.le (local.get $py) (local.get $maxYr)))
                (then
                  (local.set $rowBase (i32.mul (local.get $r) (i32.const 67)))
                  (local.set $c (local.get $c0))
                  (block $cDone
                    (loop $cLoop
                      (br_if $cDone (i32.gt_s (local.get $c) (local.get $c1)))
                      (block $nextCol
                        (local.set $px (f64.sub (f64.load offset=35920 (i32.shl (local.get $c) (i32.const 3))) (local.get $ax)))
                        (br_if $nextCol (i32.or (f64.lt (local.get $px) (local.get $minXr)) (f64.gt (local.get $px) (local.get $maxXr))))
                        (local.set $along (f64.div (f64.add (f64.mul (local.get $px) (local.get $dx)) (f64.mul (local.get $py) (local.get $dy))) (local.get $len2)))
                        (if (f64.le (local.get $along) (f64.const 0))
                          (then
                            (local.set $t (f64.const 0))
                            (local.set $d (f64.sqrt (f64.add (f64.mul (local.get $px) (local.get $px)) (f64.mul (local.get $py) (local.get $py))))))
                          (else
                            (if (f64.ge (local.get $along) (f64.const 1))
                              (then
                                (local.set $t (f64.const 1))
                                (local.set $ex (f64.sub (local.get $px) (local.get $dx)))
                                (local.set $ey (f64.sub (local.get $py) (local.get $dy)))
                                (local.set $d (f64.sqrt (f64.add (f64.mul (local.get $ex) (local.get $ex)) (f64.mul (local.get $ey) (local.get $ey))))))
                              (else
                                (local.set $t (local.get $along))
                                (local.set $w (f64.mul (local.get $t) (f64.sub (f64.const 1) (local.get $t))))
                                (local.set $q (f64.sub (f64.const 1) (f64.mul (f64.const 2) (local.get $t))))
                                (local.set $d
                                  (f64.abs
                                    (f64.sub
                                      (f64.div (f64.sub (f64.mul (local.get $dx) (local.get $py)) (f64.mul (local.get $dy) (local.get $px))) (local.get $len))
                                      (f64.add
                                        (f64.mul (f64.mul (local.get $m1) (f64.const 4)) (local.get $w))
                                        (f64.mul (f64.mul (f64.mul (local.get $m2) (f64.const 10.392)) (local.get $w)) (local.get $q))))))))))
                        (local.set $hw (call $lerp (local.get $ha) (local.get $hb) (local.get $t)))
                        (local.set $plat (f64.max (f64.mul (local.get $hw) (f64.const 0.5)) (f64.const 1)))
                        (br_if $nextCol
                          (i32.and
                            (f64.ge (local.get $d) (local.get $valley))
                            (f64.ge (local.get $d) (f64.add (f64.add (local.get $hw) (local.get $plat)) (f64.const 20)))))
                        (local.set $S (call $lerp (local.get $sa) (local.get $sbV) (local.get $t)))
                        (local.set $D (call $lerp (local.get $da) (local.get $db) (local.get $t)))
                        (local.set $fade (f64.const 0))
                        (if (i32.and (local.get $sFlags) (i32.const 8))
                          (then (local.set $fade (call $smoothstep (f64.const 0.3) (f64.const 0.55) (local.get $t))))
                          (else
                            (if (i32.and (local.get $sFlags) (i32.const 16))
                              (then (local.set $fade (f64.sub (f64.const 1) (call $smoothstep (f64.const 0.45) (f64.const 0.7) (local.get $t))))))))
                        (if (f64.lt (local.get $d) (local.get $hw))
                          (then
                            (local.set $x (f64.div (local.get $d) (local.get $hw)))
                            (local.set $V (f64.sub (local.get $S) (f64.mul (local.get $D) (f64.sub (f64.const 1) (f64.mul (local.get $x) (local.get $x)))))))
                          (else
                            (local.set $V (f64.add (local.get $S) (f64.mul (f64.const 0.08) (f64.sub (local.get $d) (local.get $hw)))))))
                        (local.set $r0v (f64.add (local.get $hw) (f64.mul (f64.const 0.15) (f64.sub (local.get $valley) (local.get $hw)))))
                        (local.set $tw
                          (if (result f64) (f64.gt (local.get $valley) (local.get $r0v))
                            (then (call $smoothstep (local.get $r0v) (local.get $valley) (local.get $d)))
                            (else (if (result f64) (f64.ge (local.get $d) (local.get $valley)) (then (f64.const 1)) (else (f64.const 0))))))
                        (local.set $idx (i32.add (local.get $rowBase) (local.get $c)))
                        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
                        (local.set $b (f64.load offset=0 (local.get $off8)))
                        (local.set $h
                          (if (result f64) (f64.ge (local.get $tw) (f64.const 1))
                            (then (local.get $b))
                            (else (f64.add (local.get $V) (f64.mul (f64.sub (local.get $b) (local.get $V)) (local.get $tw))))))
                        (if (i32.and (f64.gt (local.get $fade) (f64.const 0)) (f64.gt (local.get $h) (local.get $b)))
                          (then (local.set $h (f64.sub (local.get $h) (f64.mul (f64.sub (local.get $h) (local.get $b)) (local.get $fade))))))
                        (if (f64.gt (local.get $d) (local.get $hw))
                          (then
                            (local.set $x (f64.sub (local.get $d) (local.get $hw)))
                            (local.set $lev
                              (f64.sub
                                (f64.sub
                                  (f64.add (local.get $S) (f64.min (f64.mul (f64.const 0.8) (local.get $x)) (f64.const 0.3)))
                                  (f64.mul (f64.const 0.6)
                                    (if (result f64) (f64.gt (local.get $x) (local.get $plat))
                                      (then (f64.sub (local.get $x) (local.get $plat)))
                                      (else (f64.const 0)))))
                                (f64.mul (f64.const 1e5)
                                  (call $smoothstep (f64.add (local.get $plat) (f64.const 10)) (f64.add (local.get $plat) (f64.const 20)) (local.get $x)))))
                            (if (f64.gt (local.get $fade) (f64.const 0))
                              (then (local.set $lev (f64.sub (local.get $lev) (f64.mul (f64.const 1e5) (local.get $fade))))))
                            (if (f64.gt (local.get $lev) (local.get $h)) (then (local.set $h (local.get $lev))))))
                        (local.set $bw (f64.max (f64.mul (f64.const 0.5) (local.get $hw)) (f64.const 2)))
                        (local.set $cut (if (result f64) (f64.lt (local.get $h) (local.get $b)) (then (f64.sub (local.get $b) (local.get $h))) (else (f64.const 0))))
                        (local.set $raise (if (result f64) (f64.gt (local.get $h) (local.get $b)) (then (f64.sub (local.get $h) (local.get $b))) (else (f64.const 0))))
                        (local.set $damp
                          (if (result f64) (f64.lt (local.get $d) (local.get $hw))
                            (then (f64.const 1))
                            (else (f64.sub (f64.const 1) (call $smoothstep (local.get $hw) (f64.add (local.get $hw) (local.get $bw)) (local.get $d))))))
                        (if (f64.gt (local.get $fade) (f64.const 0))
                          (then (local.set $damp (f64.mul (local.get $damp) (f64.sub (f64.const 1) (local.get $fade))))))
                        (call $addContrib (local.get $idx) (local.get $cut) (local.get $raise) (local.get $damp))

                        (local.set $interior
                          (i32.and
                            (i32.and (i32.ge_s (local.get $r) (i32.const 1)) (i32.le_s (local.get $r) (i32.const 65)))
                            (i32.and (i32.ge_s (local.get $c) (i32.const 1)) (i32.le_s (local.get $c) (i32.const 65)))))
                        (if (i32.and (local.get $interior) (i32.and (f64.lt (local.get $d) (local.get $hw)) (i32.eqz (i32.and (local.get $sFlags) (i32.const 4)))))
                          (then
                            (local.set $score (f64.div (local.get $d) (local.get $hw)))
                            (local.set $wFlags (i32.load8_u offset=328864 (local.get $idx)))
                            (if (i32.or (i32.eqz (i32.and (local.get $wFlags) (i32.const 1)))
                                        (f64.lt (local.get $score) (f64.load offset=180688 (local.get $off8))))
                              (then
                                (f64.store offset=180688 (local.get $off8) (local.get $score))
                                (f64.store offset=216608 (local.get $off8) (local.get $S))
                                (local.set $v (call $lerp (local.get $va) (local.get $vb) (local.get $t)))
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
                                        (f64.mul (f64.mul (local.get $m1) (f64.const 4)) (local.get $q))
                                        (f64.mul (f64.mul (local.get $m2) (f64.const 10.392))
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
                                (i32.store8 offset=328864 (local.get $idx) (local.get $wFlags)))))))
                      (local.set $c (i32.add (local.get $c) (i32.const 1)))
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

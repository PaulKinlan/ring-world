;; Zero-import 2-wide f64x2 SIMD WebAssembly full per-creature kernel for packages/sim/src/fauna/steering.ts.
;; Accelerates:
;;   1) steer -- toroidal deltaPosS projection, descending-order contiguous counting-sort 16x16 spatial hash,
;;               fused-species 2-wide f64x2 SIMD 3x3 boid screening (v128.any_true fast skip, zero double work),
;;               home-herd tether, behavior steering, full velocity/position/yaw integration,
;;               and staggered ground-cache staleness + dirty-slot compaction
;;   2) post  -- vertical conformance across all 5 body plans and gaitPhase wrap
;; Strictly <= 4,096 B, 0 imports, static 1-page memory (64 KiB, 0 memory.grow), 0-ULP vs TS.
;;
;; Memory layout (single static 64 KiB page, ends at 27,938 B):
;;   0x0000 .. 0x01FF : bucketCount/Cur u16[256] (512 B)  [offset=0]
;;   0x0200 .. 0x037F : creatureBucket  u16[192] (384 B)  [offset=512]
;;   0x0400 .. 0x06FF : relS            f32[192] (768 B)  [offset=1024]
;;   0x0700 .. 0x09FF : relU            f32[192] (768 B)  [offset=1792]
;;   0x0A00 .. 0x0FFF : bufTs0          f64[192](1536 B)  [offset=2560]
;;   0x1000 .. 0x12FF : bufS            f32[192] (768 B)  [offset=4096]
;;   0x1300 .. 0x18FF : bufU            f64[192](1536 B)  [offset=4864]
;;   0x1900 .. 0x1BFF : bufVelS         f32[192] (768 B)  [offset=6400]
;;   0x1C00 .. 0x1EFF : bufVelU         f32[192] (768 B)  [offset=7168]
;;   0x1F00 .. 0x207F : bufSpeciesId    u16[192] (384 B)  [offset=7936]
;;   0x2080 .. 0x21FF : bufHerdIdx      u16[192] (384 B)  [offset=8320]
;;   0x2200 .. 0x24FF : bufSeed         u32[192] (768 B)  [offset=8704]
;;   0x2500 .. 0x273F : herdAnchorTs0   f64[72]  (576 B)  [offset=9472]
;;   0x2740 .. 0x285F : herdAnchorS     f32[72]  (288 B)  [offset=10048]
;;   0x2880 .. 0x2ABF : herdAnchorU     f64[72]  (576 B)  [offset=10368]
;;   0x2AC0 .. 0x2BDF : herdFleeTimer   f32[72]  (288 B)  [offset=10944]
;;   0x2C00 .. 0x2DFF : spCruise        f64[64]  (512 B)  [offset=11264]
;;   0x2E00 .. 0x2FFF : spBodyLen       f64[64]  (512 B)  [offset=11776]
;;   0x3000 .. 0x303F : spBodyPlan      u8[64]    (64 B)  [offset=12288]
;;   0x3040 .. 0x307F : spActivity      u8[64]    (64 B)  [offset=12352]
;;   0x3080 .. 0x367F : flatRelS        f64[192](1536 B)  [offset=12416, 16-B aligned]
;;   0x3680 .. 0x3C7F : flatRelU        f64[192](1536 B)  [offset=13952, 16-B aligned]
;;   0x3C80 .. 0x427F : outSpeedMag     f64[192](1536 B)  [offset=15488]
;;   0x4280 .. 0x433F : outBehavior     u8[192]  (192 B)  [offset=17024]
;;   0x4340 .. 0x463F : bufH            f32[192] (768 B)  [offset=17216]
;;   0x4640 .. 0x493F : bufVelH         f32[192] (768 B)  [offset=17984]
;;   0x4940 .. 0x4C3F : bufYawRad       f32[192] (768 B)  [offset=18752]
;;   0x4C40 .. 0x4F3F : bufGaitPhase    f32[192] (768 B)  [offset=19520]
;;   0x4F40 .. 0x523F : cacheGroundH    f32[192] (768 B)  [offset=20288]
;;   0x5240 .. 0x553F : cacheLastS      f32[192] (768 B)  [offset=21056]
;;   0x5540 .. 0x583F : cacheLastU      f32[192] (768 B)  [offset=21824]
;;   0x5840 .. 0x58FF : cacheHas        u8[192]  (192 B)  [offset=22592]
;;   0x5900 .. 0x5A7F : dirtyGroundIdx  u16[192] (384 B)  [offset=22784]
;;   0x5A80 .. 0x5B9F : herdBaseH       f32[72]  (288 B)  [offset=23168]
;;   0x5BA0 .. 0x5D9F : spShoulderH     f64[64]  (512 B)  [offset=23456]
;;   0x5DA0 .. 0x609F : flatVelS        f32[192] (768 B)  [offset=23968]
;;   0x60A0 .. 0x639F : flatVelU        f32[192] (768 B)  [offset=24736]
;;   0x63A0 .. 0x651F : flatIdx         u16[192] (384 B)  [offset=25504]
;;   0x6520 .. 0x6B1F : flatSpId64      u64[192](1536 B)  [offset=25888, 16-B aligned]
;;   0x6B20 .. 0x6D21 : bucketStart     u16[257] (514 B)  [offset=27424]

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $C64 f64 (f64.const 64.0))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $C035 f64 (f64.const 0.35))
  (global $C045 f64 (f64.const 0.45))
  (global $C12 f64 (f64.const 1.2))
  (global $C22 f64 (f64.const 2.2))
  (global $C24 f64 (f64.const 2.4))
  (global $C008 f64 (f64.const 0.08))
  (global $C014 f64 (f64.const 0.14))
  (global $C015 f64 (f64.const 0.15))
  (global $C08 f64 (f64.const 0.8))
  (global $C18 f64 (f64.const 1.8))
  (global $C0001 f64 (f64.const 0.001))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $Z)))

  (func $fin_or_z (param $x f64) (result f64)
    (select (local.get $x) (global.get $Z) (call $is_fin (local.get $x))))

  (func $lerp (param $a f64) (param $b f64) (param $t f64) (result f64)
    (f64.add (local.get $a) (f64.mul (f64.sub (local.get $b) (local.get $a)) (local.get $t))))

  (func $clamp_dt (param $dt f64) (param $k f64) (result f64)
    (f64.min (global.get $ONE) (f64.mul (local.get $dt) (local.get $k))))

  (func $sq2 (param $a f64) (param $b f64) (result f64)
    (f64.add (f64.mul (local.get $a) (local.get $a)) (f64.mul (local.get $b) (local.get $b))))

  (func $frem (param $x f64) (param $m f64) (result f64)
    (f64.sub (local.get $x) (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (if (f64.lt (local.tee $r (call $frem (local.get $x) (local.get $m))) (global.get $Z))
      (then (local.set $r (f64.add (local.get $r) (local.get $m)))))
    (if (f64.ge (local.get $r) (local.get $m))
      (then (local.set $r (f64.sub (local.get $r) (local.get $m)))))
    (select (global.get $Z) (local.get $r) (f64.eq (local.get $r) (global.get $Z))))

  (func $norm_tile_s
    (param $i i32)
    (param $deltaS f64)
    (param $tilesAround0 f64)
    (local $off4 i32)
    (local $off8 i32)
    (local $rawTs0 f64)
    (local $nextTs0 f64)
    (local $nextS f64)
    (local $f32S f64)

    (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
    (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
    (if (call $is_fin (local.tee $rawTs0 (f64.load offset=2560 (local.get $off8))))
      (then
        (if
          (i32.or
            (f64.lt (local.get $rawTs0) (global.get $Z))
            (f64.ge (local.get $rawTs0) (local.get $tilesAround0)))
          (then (local.set $nextTs0 (call $floor_mod (local.get $rawTs0) (local.get $tilesAround0))))
          (else
            (local.set $nextTs0 (select (global.get $Z) (local.get $rawTs0) (f64.eq (local.get $rawTs0) (global.get $Z)))))))
      (else (local.set $nextTs0 (global.get $Z))))

    (if
      (i32.or
        (f64.lt
          (local.tee $nextS
            (call $fin_or_z (f64.add (f64.promote_f32 (f32.load offset=4096 (local.get $off4))) (local.get $deltaS))))
          (global.get $Z))
        (f64.ge (local.get $nextS) (global.get $C64)))
      (then
        (local.set $nextTs0
          (call $floor_mod
            (f64.add (local.get $nextTs0) (f64.floor (f64.div (local.get $nextS) (global.get $C64))))
            (local.get $tilesAround0)))
        (local.set $nextS (call $floor_mod (local.get $nextS) (global.get $C64)))))

    (if (f64.ge (local.tee $f32S (f64.promote_f32 (f32.demote_f64 (local.get $nextS)))) (global.get $C64))
      (then
        (local.set $f32S (global.get $Z))
        (local.set $nextTs0
          (call $floor_mod (f64.add (local.get $nextTs0) (global.get $ONE)) (local.get $tilesAround0))))
      (else
        (if (i32.or (f64.lt (local.get $f32S) (global.get $Z)) (f64.ne (local.get $f32S) (local.get $f32S)))
          (then (local.set $f32S (global.get $Z))))))

    (f64.store offset=2560 (local.get $off8) (call $fin_or_z (local.get $nextTs0)))
    (f32.store offset=4096 (local.get $off4) (f32.demote_f64 (local.get $f32S))))

  ;; Matches det-trig.ts:faunaTrig bit-for-bit (0-ULP).
  (func $det_trig (param $xIn f64) (param $isCos i32) (result f64)
    (local $x f64)
    (local $q f64)
    (local $r f64)
    (local $quad i32)
    (local $z f64)
    (local $v f64)
    (if (i32.eqz (call $is_fin (local.get $xIn))) (then (return (global.get $Z))))
    (if (f64.gt (f64.abs (local.tee $x (local.get $xIn))) (f64.promote_f32 (f32.const 10000000.0)))
      (then (local.set $x (call $floor_mod (local.get $x) (global.get $TWO_PI)))))
    (local.set $q (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (global.get $HALF))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $q) (f64.const 1.5707963267341256)))
        (f64.mul (local.get $q) (f64.const 6.077100506506192e-11))))
    (local.set $quad (i32.and (i32.add (i32.trunc_f64_s (local.get $q)) (local.get $isCos)) (i32.const 3)))
    (local.set $z (f64.mul (local.get $r) (local.get $r)))
    (local.set $v
      (if (result f64) (i32.eqz (i32.and (local.get $quad) (i32.const 1)))
        (then
          (f64.add (local.get $r)
            (f64.mul (f64.mul (local.get $r) (local.get $z))
              (f64.add (f64.const -0.16666666666666632)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 0.00833333333332249)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const -0.0001984126982985795)
                        (f64.mul (local.get $z) (f64.const 0.0000027557313707070068))))))))))
        (else
          (f64.add
            (f64.sub (global.get $ONE) (f64.mul (global.get $HALF) (local.get $z)))
            (f64.mul (f64.mul (local.get $z) (local.get $z))
              (f64.add (f64.const 0.0416666666666666)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -0.001388888888887411)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const 0.00002480158728947673)
                        (f64.mul (local.get $z) (f64.const -2.7557314351390663e-7))))))))))))
    (select (f64.neg (local.get $v)) (local.get $v) (i32.and (local.get $quad) (i32.const 2))))

  ;; Matches det-trig.ts:faunaAtan2 bit-for-bit (0-ULP).
  (func $det_atan2 (param $y f64) (param $x f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $swap i32)
    (local $u f64)
    (local $t f64)
    (local $base f64)
    (local $z f64)
    (local $a f64)
    (if (i32.eqz (i32.and (call $is_fin (local.get $y)) (call $is_fin (local.get $x))))
      (then (return (global.get $Z))))
    (if (f64.eq (f64.add (local.tee $ax (f64.abs (local.get $x))) (local.tee $ay (f64.abs (local.get $y)))) (global.get $Z))
      (then (return (global.get $Z))))
    (local.set $u
      (if (result f64) (local.tee $swap (f64.gt (local.get $ay) (local.get $ax)))
        (then (f64.div (local.get $ax) (local.get $ay)))
        (else (f64.div (local.get $ay) (local.get $ax)))))
    (if (f64.gt (local.get $u) (f64.const 0.41421356237309503))
      (then
        (local.set $t (f64.div (f64.sub (local.get $u) (global.get $ONE)) (f64.add (local.get $u) (global.get $ONE))))
        (local.set $base (f64.const 0.7853981633974483)))
      (else
        (local.set $t (local.get $u))
        (local.set $base (global.get $Z))))
    (local.set $z (f64.mul (local.get $t) (local.get $t)))
    (local.set $a
      (f64.add
        (local.get $base)
        (f64.sub (local.get $t)
          (f64.mul (f64.mul (local.get $t) (local.get $z))
            (f64.add (f64.const 0.3333333327925342)
              (f64.mul (local.get $z)
                (f64.add (f64.const -0.1999997725861585)
                  (f64.mul (local.get $z)
                    (f64.add (f64.const 0.14284151191922123)
                      (f64.mul (local.get $z)
                        (f64.add (f64.const -0.11071365001796206)
                          (f64.mul (local.get $z)
                            (f64.add (f64.const 0.08624676033106214)
                              (f64.mul (local.get $z) (f64.const -0.050481382770356374)))))))))))))))
    (if (local.get $swap)
      (then (local.set $a (f64.sub (f64.const 1.5707963267948966) (local.get $a)))))
    (if (f64.lt (local.get $x) (global.get $Z))
      (then (local.set $a (f64.sub (f64.mul (global.get $TWO_PI) (global.get $HALF)) (local.get $a)))))
    (if (f64.lt (local.get $y) (global.get $Z))
      (then (local.set $a (f64.neg (local.get $a)))))
    (select (global.get $Z) (local.get $a) (f64.eq (local.get $a) (global.get $Z))))

  ;; Fast-path 0-ULP deltaPosS: skips f64.div whenever |dt| < tiles and |d| < c.
  (func $delta_pos_s
    (param $aTs0 f64)
    (param $aS f64)
    (param $bTs0 f64)
    (param $bS f64)
    (param $c f64)
    (param $halfC f64)
    (param $tiles f64)
    (param $halfTiles f64)
    (result f64)
    (local $dt f64)
    (local $d f64)
    (if (f64.ge (f64.abs (local.tee $dt (f64.sub (local.get $bTs0) (local.get $aTs0)))) (local.get $tiles))
      (then (local.set $dt (call $frem (local.get $dt) (local.get $tiles)))))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))
    (if
      (f64.ge
        (f64.abs
          (local.tee $d (f64.add (f64.mul (local.get $dt) (global.get $C64)) (f64.sub (local.get $bS) (local.get $aS)))))
        (local.get $c))
      (then (local.set $d (call $frem (local.get $d) (local.get $c)))))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $c)))))))
    (select (global.get $Z) (local.get $d) (f64.eq (local.get $d) (global.get $Z))))

  (func $bucket_coord (param $v f64) (result i32)
    (local $scaled f64)
    (if (result i32)
      (f64.eq
        (local.tee $scaled (f64.floor (f64.mul (f64.add (local.get $v) (f64.promote_f32 (f32.const 400.0))) (f64.const 0.02))))
        (local.get $scaled))
      (then
        (if (result i32) (f64.gt (f64.abs (local.get $scaled)) (f64.const 2147483000.0))
          (then (i32.const 0))
          (else (i32.and (i32.trunc_f64_s (local.get $scaled)) (i32.const 15)))))
      (else (i32.const 0))))

  ;; Export 1: Contiguous counting-sort hash, fused-species 2-wide f64x2 SIMD boid steering,
  ;; horizontal integration + yaw writeback, and ground-cache staleness scan. Returns dirtyGroundCount.
  (func (export "steer")
    (param $n i32)
    (param $herdCount i32)
    (param $speciesCount i32)
    (param $playerTs0 f64)
    (param $playerS f64)
    (param $playerU f64)
    (param $playerSpeedMps f64)
    (param $sunDotUp f64)
    (param $circumferenceM f64)
    (param $tilesAround0 f64)
    (param $maxU f64)
    (param $dtS f64)
    (param $tickSeq i32)
    (param $hasGroundProvider i32)
    (result i32)
    (local $i i32)
    (local $off2 i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $halfC f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $ds f64)
    (local $du f64)
    (local $bucket i32)
    (local $acc i32)
    (local $pos i32)
    (local $pOff4 i32)
    (local $pOff8 i32)
    (local $spId i32)
    (local $herdIdx i32)
    (local $relS f64)
    (local $relU f64)
    (local $distSqPlayer f64)
    (local $distPlayer f64)
    (local $cgx i32)
    (local $cgy i32)
    (local $sepRadius f64)
    (local $sepRadiusSq f64)
    (local $sepS f64)
    (local $sepU f64)
    (local $alignS f64)
    (local $alignU f64)
    (local $cohS f64)
    (local $cohU f64)
    (local $flockN i32)
    (local $dy i32)
    (local $dx i32)
    (local $by i32)
    (local $k i32)
    (local $kEnd i32)
    (local $j i32)
    (local $jOff4 i32)
    (local $kOff8 i32)
    (local $mask i32)
    (local $v1024 v128)
    (local $vMyRelS v128)
    (local $vMyRelU v128)
    (local $vSepSq v128)
    (local $vMySpId v128)
    (local $vDs v128)
    (local $vDu v128)
    (local $vD2 v128)
    (local $vSep v128)
    (local $vFlock v128)
    (local $dsN f64)
    (local $duN f64)
    (local $d2 f64)
    (local $invD f64)
    (local $push f64)
    (local $steerS f64)
    (local $steerU f64)
    (local $invN f64)
    (local $bodyPlan i32)
    (local $activity i32)
    (local $cruise f64)
    (local $calmPlayer i32)
    (local $speedGt22 i32)
    (local $alertRadius f64)
    (local $startled i32)
    (local $behavior i32)
    (local $targetSpeed f64)
    (local $dtBlend f64)
    (local $vS f64)
    (local $vU f64)
    (local $curSpd f64)
    (local $scale f64)
    (local $nextU f64)
    (local $dirtyCount i32)
    (local $spOff8 i32)
    (local $hOff4 i32)
    (local $hOff8 i32)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $n) (i32.const 192))
      (then (local.set $n (i32.const 192))))

    (local.set $dtBlend (call $clamp_dt (local.get $dtS) (f64.promote_f32 (f32.const 3.5))))
    (local.set $halfC (f64.mul (local.get $circumferenceM) (global.get $HALF)))
    (local.set $halfTiles (f64.mul (local.tee $tiles (f64.div (local.get $circumferenceM) (global.get $C64))) (global.get $HALF)))
    (local.set $calmPlayer (f64.le (local.get $playerSpeedMps) (global.get $C12)))
    (local.set $alertRadius
      (select (f64.promote_f32 (f32.const 55.0)) (f64.promote_f32 (f32.const 26.0))
        (f64.gt (local.get $playerSpeedMps) (f64.const 3.2))))
    (local.set $speedGt22 (f64.gt (local.get $playerSpeedMps) (global.get $C22)))
    (local.set $v1024 (f64x2.splat (f64.promote_f32 (f32.const 1024.0))))

    ;; Clear bucketCount[0..255] = 0 (512 B at offset=0).
    (memory.fill (i32.const 0) (i32.const 0) (i32.const 512))

    ;; Pass 1a: project relS/relU, compute bucket, tally bucketCount.
    (local.set $i (i32.const 0))
    (loop $bin_count
      (local.set $off2 (i32.shl (local.get $i) (i32.const 1)))
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (f32.store offset=1024 (local.get $off4)
        (f32.demote_f64
          (local.tee $ds
            (call $delta_pos_s
              (local.get $playerTs0)
              (local.get $playerS)
              (f64.load offset=2560 (local.get $off8))
              (f64.promote_f32 (f32.load offset=4096 (local.get $off4)))
              (local.get $circumferenceM)
              (local.get $halfC)
              (local.get $tiles)
              (local.get $halfTiles)))))
      (f32.store offset=1792 (local.get $off4)
        (f32.demote_f64 (local.tee $du (f64.sub (f64.load offset=4864 (local.get $off8)) (local.get $playerU)))))
      (i32.store16 offset=512 (local.get $off2)
        (local.tee $bucket
          (i32.shl
            (i32.or (i32.shl (call $bucket_coord (local.get $du)) (i32.const 4)) (call $bucket_coord (local.get $ds)))
            (i32.const 1))))
      (i32.store16 (local.get $bucket) (i32.add (i32.load16_u (local.get $bucket)) (i32.const 1)))
      (br_if $bin_count (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n))))

    ;; Pass 1b: exclusive prefix sum into bucketStart[0..256]; overwrite bucketCount in place as cursor=end.
    (local.set $acc (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $prefix_sum
      (i32.store16 offset=27424 (local.get $i) (local.get $acc))
      (i32.store16 (local.get $i) (local.tee $acc (i32.add (local.get $acc) (i32.load16_u (local.get $i)))))
      (br_if $prefix_sum (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 2))) (i32.const 512))))
    (i32.store16 offset=27424 (i32.const 512) (local.get $acc))

    ;; Pass 1c: scatter backward from bucketCursor so forward scan visits descending i (0-ULP vs linked list).
    (local.set $i (i32.const 0))
    (loop $scatter_flat
      (local.set $off2 (i32.shl (local.get $i) (i32.const 1)))
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $bucket (i32.load16_u offset=512 (local.get $off2)))
      (i32.store16 (local.get $bucket) (local.tee $pos (i32.sub (i32.load16_u (local.get $bucket)) (i32.const 1))))
      (local.set $pOff4 (i32.shl (local.get $pos) (i32.const 2)))
      (local.set $pOff8 (i32.shl (local.get $pos) (i32.const 3)))
      (f64.store offset=12416 (local.get $pOff8) (f64.promote_f32 (f32.load offset=1024 (local.get $off4))))
      (f64.store offset=13952 (local.get $pOff8) (f64.promote_f32 (f32.load offset=1792 (local.get $off4))))
      (f32.store offset=23968 (local.get $pOff4) (f32.load offset=6400 (local.get $off4)))
      (f32.store offset=24736 (local.get $pOff4) (f32.load offset=7168 (local.get $off4)))
      (i32.store16 offset=25504 (i32.shl (local.get $pos) (i32.const 1)) (local.get $i))
      (i64.store offset=25888 (local.get $pOff8) (i64.extend_i32_u (i32.load16_u offset=7936 (local.get $off2))))
      (br_if $scatter_flat (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n))))

    ;; Pass 2: 2-wide fused-species f64x2 SIMD (v128.any_true fast skip, zero-shift kOff8, zero reloads).
    (local.set $dirtyCount (i32.const 0))
    (local.set $i (i32.const 0))
    (loop $steer_loop
      (local.set $off2 (i32.shl (local.get $i) (i32.const 1)))
      (if (i32.lt_u (local.tee $spId (i32.load16_u offset=7936 (local.get $off2))) (local.get $speciesCount))
        (then
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $spOff8 (i32.shl (local.get $spId) (i32.const 3)))
          (if (i32.ge_u (local.tee $herdIdx (i32.load16_u offset=8320 (local.get $off2))) (local.get $herdCount))
            (then (local.set $herdIdx (i32.const 0))))
          (local.set $hOff4 (i32.shl (local.get $herdIdx) (i32.const 2)))
          (local.set $hOff8 (i32.shl (local.get $herdIdx) (i32.const 3)))
          (local.set $vMyRelS (f64x2.splat (local.tee $relS (f64.promote_f32 (f32.load offset=1024 (local.get $off4))))))
          (local.set $vMyRelU (f64x2.splat (local.tee $relU (f64.promote_f32 (f32.load offset=1792 (local.get $off4))))))
          (local.set $distPlayer
            (if (result f64)
              (f64.gt
                (local.tee $distSqPlayer (call $sq2 (local.get $relS) (local.get $relU)))
                (f64.const 1e-6))
              (then (f64.sqrt (local.get $distSqPlayer)))
              (else (global.get $C0001))))

          (local.set $cgx (call $bucket_coord (local.get $relS)))
          (local.set $cgy (call $bucket_coord (local.get $relU)))
          (local.set $sepRadius
            (f64.max (f64.promote_f32 (f32.const 2.0)) (f64.mul (f64.load offset=11776 (local.get $spOff8)) (global.get $C24))))
          (local.set $vSepSq (f64x2.splat (local.tee $sepRadiusSq (f64.mul (local.get $sepRadius) (local.get $sepRadius)))))
          (local.set $vMySpId (i64x2.splat (i64.extend_i32_u (local.get $spId))))
          (local.set $sepS (global.get $Z))
          (local.set $sepU (global.get $Z))
          (local.set $alignS (global.get $Z))
          (local.set $alignU (global.get $Z))
          (local.set $cohS (global.get $Z))
          (local.set $cohU (global.get $Z))
          (local.set $flockN (i32.const 0))

          (local.set $dy (i32.const -1))
          (loop $dy_loop
            (local.set $by
              (i32.shl (i32.and (i32.add (local.get $cgy) (local.get $dy)) (i32.const 15)) (i32.const 4)))
            (local.set $dx (i32.const -1))
            (loop $dx_loop
              (local.set $bucket
                (i32.shl
                  (i32.or (local.get $by) (i32.and (i32.add (local.get $cgx) (local.get $dx)) (i32.const 15)))
                  (i32.const 1)))
              (local.set $k (i32.load16_u offset=27424 (local.get $bucket)))
              (local.set $kEnd (i32.load16_u offset=27426 (local.get $bucket)))
              (if (i32.lt_s (local.get $k) (local.get $kEnd))
                (then
                  (local.set $kOff8 (i32.shl (local.get $k) (i32.const 3)))
                  (local.set $kEnd (i32.shl (local.get $kEnd) (i32.const 3)))
                  (loop $b_loop
                    (local.set $vDs (f64x2.sub (v128.load offset=12416 align=8 (local.get $kOff8)) (local.get $vMyRelS)))
                    (local.set $vDu (f64x2.sub (v128.load offset=13952 align=8 (local.get $kOff8)) (local.get $vMyRelU)))
                    (local.set $vD2
                      (f64x2.add (f64x2.mul (local.get $vDs) (local.get $vDs)) (f64x2.mul (local.get $vDu) (local.get $vDu))))

                    ;; Disjoint rare separation path (~3% of chunks): d2 > 1e-5 automatically excludes self (d2 == 0).
                    (if (v128.any_true (local.tee $vSep (f64x2.lt (local.get $vD2) (local.get $vSepSq))))
                      (then
                        (if
                          (local.tee $mask
                            (i32.and
                              (i64x2.bitmask (local.get $vSep))
                              (select (i32.const 3) (i32.const 1) (i32.lt_s (i32.add (local.get $kOff8) (i32.const 8)) (local.get $kEnd)))))
                          (then
                            (loop $sep_loop
                              (if (i32.and (local.get $mask) (i32.const 1))
                                (then
                                  (local.set $dsN (f64x2.extract_lane 0 (local.get $vDs)))
                                  (local.set $duN (f64x2.extract_lane 0 (local.get $vDu)))
                                  (local.set $d2 (f64x2.extract_lane 0 (local.get $vD2)))
                                  (local.set $mask (i32.and (local.get $mask) (i32.const 2))))
                                (else
                                  (local.set $dsN (f64x2.extract_lane 1 (local.get $vDs)))
                                  (local.set $duN (f64x2.extract_lane 1 (local.get $vDu)))
                                  (local.set $d2 (f64x2.extract_lane 1 (local.get $vD2)))
                                  (local.set $mask (i32.const 0))))
                              (if (f64.gt (local.get $d2) (f64.const 1e-5))
                                (then
                                  (local.set $invD (f64.div (global.get $ONE) (f64.sqrt (local.get $d2))))
                                  (local.set $push
                                    (f64.mul
                                      (f64.sub (f64.mul (local.get $sepRadius) (local.get $invD)) (global.get $ONE))
                                      (f64.promote_f32 (f32.const 2.5))))
                                  (local.set $sepS
                                    (f64.sub (local.get $sepS) (f64.mul (f64.mul (local.get $dsN) (local.get $invD)) (local.get $push))))
                                  (local.set $sepU
                                    (f64.sub (local.get $sepU) (f64.mul (f64.mul (local.get $duN) (local.get $invD)) (local.get $push))))))
                              (br_if $sep_loop (local.get $mask)))))))

                    ;; Disjoint same-species flocking path (~15% of chunks): direct lane extract, zero bitmask.
                    (if
                      (v128.any_true
                        (local.tee $vFlock
                          (v128.and
                            (f64x2.lt (local.get $vD2) (local.get $v1024))
                            (i64x2.eq (v128.load offset=25888 align=8 (local.get $kOff8)) (local.get $vMySpId)))))
                      (then
                        (local.set $j (i32.shr_u (local.get $kOff8) (i32.const 2)))
                        (local.set $jOff4 (i32.shr_u (local.get $kOff8) (i32.const 1)))
                        (if (i64.ne (i64x2.extract_lane 0 (local.get $vFlock)) (i64.const 0))
                          (then
                            (if (i32.ne (i32.load16_u offset=25504 (local.get $j)) (local.get $i))
                              (then
                                (local.set $alignS (f64.add (local.get $alignS) (f64.promote_f32 (f32.load offset=23968 (local.get $jOff4)))))
                                (local.set $alignU (f64.add (local.get $alignU) (f64.promote_f32 (f32.load offset=24736 (local.get $jOff4)))))
                                (local.set $cohS (f64.add (local.get $cohS) (f64x2.extract_lane 0 (local.get $vDs))))
                                (local.set $cohU (f64.add (local.get $cohU) (f64x2.extract_lane 0 (local.get $vDu))))
                                (local.set $flockN (i32.add (local.get $flockN) (i32.const 1)))))))
                        (if
                          (i32.and
                            (i64.ne (i64x2.extract_lane 1 (local.get $vFlock)) (i64.const 0))
                            (i32.lt_s (i32.add (local.get $kOff8) (i32.const 8)) (local.get $kEnd)))
                          (then
                            (if (i32.ne (i32.load16_u offset=25506 (local.get $j)) (local.get $i))
                              (then
                                (local.set $alignS (f64.add (local.get $alignS) (f64.promote_f32 (f32.load offset=23972 (local.get $jOff4)))))
                                (local.set $alignU (f64.add (local.get $alignU) (f64.promote_f32 (f32.load offset=24740 (local.get $jOff4)))))
                                (local.set $cohS (f64.add (local.get $cohS) (f64x2.extract_lane 1 (local.get $vDs))))
                                (local.set $cohU (f64.add (local.get $cohU) (f64x2.extract_lane 1 (local.get $vDu))))
                                (local.set $flockN (i32.add (local.get $flockN) (i32.const 1)))))))))

                    (br_if $b_loop (i32.lt_s (local.tee $kOff8 (i32.add (local.get $kOff8) (i32.const 16))) (local.get $kEnd))))))
              (br_if $dx_loop (i32.le_s (local.tee $dx (i32.add (local.get $dx) (i32.const 1))) (i32.const 1))))
            (br_if $dy_loop (i32.le_s (local.tee $dy (i32.add (local.get $dy) (i32.const 1))) (i32.const 1))))

          (local.set $steerS
            (f64.add
              (f64.mul (local.get $sepS) (global.get $C22))
              (f64.mul
                (call $delta_pos_s
                  (f64.load offset=2560 (local.get $off8))
                  (f64.promote_f32 (f32.load offset=4096 (local.get $off4)))
                  (f64.load offset=9472 (local.get $hOff8))
                  (f64.promote_f32 (f32.load offset=10048 (local.get $hOff4)))
                  (local.get $circumferenceM)
                  (local.get $halfC)
                  (local.get $tiles)
                  (local.get $halfTiles))
                (global.get $C008))))
          (local.set $steerU
            (f64.add
              (f64.mul (local.get $sepU) (global.get $C22))
              (f64.mul
                (f64.sub (f64.load offset=10368 (local.get $hOff8)) (f64.load offset=4864 (local.get $off8)))
                (global.get $C008))))
          (if (i32.gt_s (local.get $flockN) (i32.const 0))
            (then
              (local.set $invN (f64.div (global.get $ONE) (f64.convert_i32_s (local.get $flockN))))
              (local.set $steerS
                (f64.add
                  (local.get $steerS)
                  (f64.add
                    (f64.mul (f64.mul (local.get $alignS) (local.get $invN)) (global.get $C035))
                    (f64.mul (f64.mul (local.get $cohS) (local.get $invN)) (global.get $C014)))))
              (local.set $steerU
                (f64.add
                  (local.get $steerU)
                  (f64.add
                    (f64.mul (f64.mul (local.get $alignU) (local.get $invN)) (global.get $C035))
                    (f64.mul (f64.mul (local.get $cohU) (local.get $invN)) (global.get $C014)))))))

          (local.set $cruise (f64.load offset=11264 (local.get $spOff8)))
          (local.set $bodyPlan (i32.load8_u offset=12288 (local.get $spId)))
          (local.set $activity (i32.load8_u offset=12352 (local.get $spId)))
          (local.set $startled
            (i32.or
              (f64.gt (f64.promote_f32 (f32.load offset=10944 (local.get $hOff4))) (global.get $Z))
              (i32.and (f64.lt (local.get $distPlayer) (local.get $alertRadius)) (local.get $speedGt22))))

          (local.set $behavior (i32.const 1))
          (local.set $targetSpeed (local.get $cruise))
          (if (i32.or (local.get $startled) (local.get $calmPlayer))
            (then
              (local.set $dsN (f64.div (local.get $relS) (local.get $distPlayer)))
              (local.set $duN (f64.div (local.get $relU) (local.get $distPlayer)))))

          (if (i32.eq (local.get $bodyPlan) (i32.const 4))
            (then
              (if
                (i32.and (f64.lt (local.get $distPlayer) (f64.promote_f32 (f32.const 22.0))) (local.get $calmPlayer))
                (then
                  (local.set $behavior (i32.const 3))
                  (local.set $targetSpeed (f64.mul (local.get $cruise) (global.get $C035)))
                  (local.set $steerS (f64.sub (local.get $steerS) (f64.mul (local.get $dsN) (f64.promote_f32 (f32.const 0.4)))))
                  (local.set $steerU (f64.sub (local.get $steerU) (f64.mul (local.get $duN) (f64.promote_f32 (f32.const 0.4))))))
                (else
                  (local.set $behavior (i32.const 8)))))
            (else
              (if (local.get $startled)
                (then
                  (if (i32.eq (local.get $bodyPlan) (i32.const 1))
                    (then
                      (local.set $behavior (i32.const 7))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (global.get $C015))))
                    (else
                      (local.set $behavior (i32.const 2))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 1.48)))
                      (local.set $steerS
                        (f64.add (local.get $steerS) (f64.mul (f64.mul (local.get $dsN) (local.get $targetSpeed)) (global.get $C18))))
                      (local.set $steerU
                        (f64.add (local.get $steerU) (f64.mul (f64.mul (local.get $duN) (local.get $targetSpeed)) (global.get $C18)))))))
                (else
                  (if
                    (i32.or
                      (i32.and (i32.eqz (local.get $activity)) (f64.lt (local.get $sunDotUp) (f64.const -0.05)))
                      (i32.and (i32.eq (local.get $activity) (i32.const 1)) (f64.gt (local.get $sunDotUp) (f64.const 0.2))))
                    (then
                      (local.set $behavior (i32.const 4))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.12))))
                    (else
                      (if
                        (i32.and
                          (local.get $calmPlayer)
                          (i32.and
                            (f64.lt (local.get $distPlayer) (f64.promote_f32 (f32.const 30.0)))
                            (f64.gt (local.get $distPlayer) (f64.promote_f32 (f32.const 6.0)))))
                        (then
                          (local.set $behavior (i32.const 3))
                          (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.3)))
                          (local.set $steerS (f64.sub (local.get $steerS) (f64.mul (local.get $dsN) (global.get $C045))))
                          (local.set $steerU (f64.sub (local.get $steerU) (f64.mul (local.get $duN) (global.get $C045)))))
                        (else
                          (if (i32.eq (local.get $bodyPlan) (i32.const 2))
                            (then (local.set $behavior (i32.const 5)))
                            (else
                              (if (i32.eq (local.get $bodyPlan) (i32.const 3))
                                (then (local.set $behavior (i32.const 6)))
                                (else
                                  (if (i32.eqz (local.get $bodyPlan))
                                    (then
                                      (if
                                        (i32.eqz
                                          (i32.and
                                            (i32.xor
                                              (i32.load offset=8704 (local.get $off4))
                                              (i32.shr_s (local.get $tickSeq) (i32.const 7)))
                                            (i32.const 3)))
                                        (then
                                          (local.set $behavior (i32.const 0))
                                          (local.set $targetSpeed (f64.mul (local.get $targetSpeed) (f64.const 0.28)))))))))))))))))))

          (local.set $vS
            (f64.add
              (f64.promote_f32 (f32.load offset=6400 (local.get $off4)))
              (f64.mul (f64.mul (local.get $steerS) (local.get $dtS)) (global.get $C24))))
          (local.set $vU
            (f64.add
              (f64.promote_f32 (f32.load offset=7168 (local.get $off4)))
              (f64.mul (f64.mul (local.get $steerU) (local.get $dtS)) (global.get $C24))))
          (if
            (f64.gt
              (local.tee $curSpd (f64.sqrt (call $sq2 (local.get $vS) (local.get $vU))))
              (f64.const 1e-4))
            (then
              (local.set $vS
                (f64.mul (local.get $vS)
                  (local.tee $scale
                    (f64.div (call $lerp (local.get $curSpd) (local.get $targetSpeed) (local.get $dtBlend)) (local.get $curSpd)))))
              (local.set $vU (f64.mul (local.get $vU) (local.get $scale))))
            (else
              (local.set $vS
                (f64.mul (call $det_trig (local.tee $dsN (f64.promote_f32 (f32.load offset=18752 (local.get $off4)))) (i32.const 1)) (local.get $targetSpeed)))
              (local.set $vU (f64.mul (call $det_trig (local.get $dsN) (i32.const 0)) (local.get $targetSpeed)))))

          (if (i32.eqz (i32.and (call $is_fin (local.get $vS)) (call $is_fin (local.get $vU))))
            (then
              (local.set $vS (local.get $targetSpeed))
              (local.set $vU (global.get $Z))))

          (call $norm_tile_s (local.get $i) (f64.mul (local.get $vS) (local.get $dtS)) (local.get $tilesAround0))

          (if
            (f64.lt
              (local.tee $nextU (f64.add (f64.load offset=4864 (local.get $off8)) (f64.mul (local.get $vU) (local.get $dtS))))
              (f64.neg (local.get $maxU)))
            (then
              (local.set $nextU (f64.neg (local.get $maxU)))
              (local.set $vU (f64.abs (local.get $vU))))
            (else
              (if (f64.gt (local.get $nextU) (local.get $maxU))
                (then
                  (local.set $nextU (local.get $maxU))
                  (local.set $vU (f64.neg (f64.abs (local.get $vU))))))))
          (local.set $nextU (call $fin_or_z (local.get $nextU)))
          (f64.store offset=4864 (local.get $off8) (local.get $nextU))
          (f32.store offset=6400 (local.get $off4) (f32.demote_f64 (local.get $vS)))
          (f32.store offset=7168 (local.get $off4) (f32.demote_f64 (local.get $vU)))
          (f32.store offset=18752 (local.get $off4)
            (f32.demote_f64 (call $fin_or_z (call $det_atan2 (local.get $vU) (local.get $vS)))))
          (f64.store offset=15488 (local.get $off8) (f64.sqrt (call $sq2 (local.get $vS) (local.get $vU))))
          (i32.store8 offset=17024 (local.get $i) (local.get $behavior))

          (local.set $dsN (f64.promote_f32 (f32.load offset=4096 (local.get $off4))))
          (if
            (i32.or
              (i32.eqz (i32.load8_u offset=22592 (local.get $i)))
              (f64.gt
                (f64.add
                  (f64.min
                    (local.tee $duN (f64.abs (f64.sub (local.get $dsN) (f64.promote_f32 (f32.load offset=21056 (local.get $off4))))))
                    (f64.sub (global.get $C64) (local.get $duN)))
                  (f64.abs (f64.sub (local.get $nextU) (f64.promote_f32 (f32.load offset=21824 (local.get $off4))))))
                (global.get $C08)))
            (then
              (f32.store offset=21056 (local.get $off4) (f32.demote_f64 (local.get $dsN)))
              (f32.store offset=21824 (local.get $off4) (f32.demote_f64 (local.get $nextU)))
              (i32.store8 offset=22592 (local.get $i) (i32.const 1))
              (if (local.get $hasGroundProvider)
                (then
                  (i32.store16 offset=22784 (i32.shl (local.get $dirtyCount) (i32.const 1)) (local.get $i))
                  (local.set $dirtyCount (i32.add (local.get $dirtyCount) (i32.const 1))))
                (else
                  (f32.store offset=20288 (local.get $off4)
                    (f32.demote_f64 (call $fin_or_z (f64.promote_f32 (f32.load offset=23168 (local.get $hOff4))))))))))))

      (br_if $steer_loop (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n))))

    (local.get $dirtyCount))

  ;; Export 2: Vertical conformance (all 5 body plans) and gaitPhase wrap.
  (func (export "post")
    (param $n i32)
    (param $speciesCount i32)
    (param $waterLevelM f64)
    (param $dtS f64)
    (param $tickSeq i32)
    (local $i i32)
    (local $off4 i32)
    (local $behavior i32)
    (local $spId i32)
    (local $bodyPlan i32)
    (local $waterRefM f64)
    (local $dtDenom f64)
    (local $dt8 f64)
    (local $dt5 f64)
    (local $dt25 f64)
    (local $gH f64)
    (local $origH f64)
    (local $nextH f64)
    (local $vH f64)
    (local $minH f64)
    (local $maxWaterH f64)
    (local $surfRef f64)
    (local $curGait f64)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $n) (i32.const 192))
      (then (local.set $n (i32.const 192))))

    (local.set $waterRefM (call $fin_or_z (local.get $waterLevelM)))
    (local.set $dtDenom (f64.max (local.get $dtS) (global.get $C0001)))
    (local.set $dt8 (call $clamp_dt (local.get $dtS) (f64.promote_f32 (f32.const 8.0))))
    (local.set $dt5 (call $clamp_dt (local.get $dtS) (f64.promote_f32 (f32.const 5.0))))
    (local.set $dt25 (call $clamp_dt (local.get $dtS) (f64.promote_f32 (f32.const 2.5))))

    (local.set $i (i32.const 0))
    (loop $post_loop
      (if (i32.lt_u (local.tee $spId (i32.load16_u offset=7936 (i32.shl (local.get $i) (i32.const 1)))) (local.get $speciesCount))
        (then
          (local.set $behavior (i32.load8_u offset=17024 (local.get $i)))
          (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
          (local.set $bodyPlan (i32.load8_u offset=12288 (local.get $spId)))
          (local.set $surfRef (f64.max (local.tee $gH (f64.promote_f32 (f32.load offset=20288 (local.get $off4)))) (local.get $waterRefM)))
          (local.set $nextH
            (select
              (local.tee $origH (f64.promote_f32 (f32.load offset=17216 (local.get $off4))))
              (local.get $waterRefM)
              (call $is_fin (local.get $origH))))
          (local.set $curGait (f64.promote_f32 (f32.load offset=19520 (local.get $off4))))

          (if (i32.or (i32.eqz (local.get $bodyPlan)) (i32.eq (local.get $bodyPlan) (i32.const 4)))
            (then
              (local.set $vH (f64.div (f64.sub (local.get $surfRef) (local.get $nextH)) (local.get $dtDenom)))
              (local.set $nextH (local.get $surfRef)))
            (else
              (if (i32.eq (local.get $bodyPlan) (i32.const 1))
                (then
                  (local.set $nextH
                    (call $lerp
                      (local.get $nextH)
                      (f64.add
                        (local.get $surfRef)
                        (if (result f64) (i32.eq (local.get $behavior) (i32.const 7))
                          (then
                            (f64.neg
                              (f64.min
                                (global.get $C045)
                                (f64.mul (f64.load offset=23456 (i32.shl (local.get $spId) (i32.const 3))) (f64.const 0.6)))))
                          (else (global.get $Z))))
                      (local.get $dt8))))
                (else
                  (if (i32.eq (local.get $bodyPlan) (i32.const 2))
                    (then
                      (local.set $minH (f64.add (local.get $gH) (global.get $C015)))
                      (local.set $maxWaterH (f64.sub (local.get $waterRefM) (f64.const 0.1)))
                      (local.set $nextH
                        (f64.min
                          (f64.sub (local.get $waterRefM) (f64.const 0.05))
                          (call $lerp
                            (local.get $nextH)
                            (if (result f64) (f64.lt (local.get $minH) (local.get $maxWaterH))
                              (then
                                (f64.max
                                  (local.get $minH)
                                  (f64.min
                                    (local.get $maxWaterH)
                                    (f64.add
                                      (f64.add (local.get $minH) (global.get $C08))
                                      (f64.mul (call $det_trig (f64.mul (local.get $curGait) (global.get $HALF)) (i32.const 0)) (global.get $C035))))))
                              (else (local.get $maxWaterH)))
                            (local.get $dt5)))))
                    (else
                      (local.set $nextH
                        (call $lerp
                          (local.get $nextH)
                          (f64.add
                            (f64.add
                              (local.get $surfRef)
                              (f64.add
                                (f64.promote_f32 (f32.const 22.0))
                                (f64.convert_i32_u (i32.and (i32.load offset=8704 (local.get $off4)) (i32.const 31)))))
                            (f64.mul
                              (call $det_trig
                                (f64.mul (f64.convert_i32_s (i32.add (local.get $tickSeq) (local.get $i))) (f64.const 0.04))
                                (i32.const 0))
                              (f64.promote_f32 (f32.const 1.5))))
                          (local.get $dt25)))
                      (if (f64.lt (f64.sub (local.get $nextH) (local.get $surfRef)) (local.tee $minH (f64.const 15.05)))
                        (then (local.set $nextH (f64.add (local.get $surfRef) (local.get $minH)))))))))
              (local.set $vH (f64.div (f64.sub (local.get $nextH) (local.get $origH)) (local.get $dtDenom)))))

          (f32.store offset=17216 (local.get $off4) (f32.demote_f64 (local.get $nextH)))
          (f32.store offset=17984 (local.get $off4) (f32.demote_f64 (call $fin_or_z (local.get $vH))))
          (f32.store offset=19520 (local.get $off4)
            (f32.demote_f64
              (call $fin_or_z
                (call $floor_mod
                  (f64.add
                    (local.get $curGait)
                    (f64.mul
                      (f64.mul
                        (f64.mul
                          (f64.mul
                            (f64.div
                              (f64.load offset=15488 (i32.shl (local.get $i) (i32.const 3)))
                              (f64.max (global.get $C08) (f64.mul (f64.load offset=11776 (i32.shl (local.get $spId) (i32.const 3))) (global.get $C12))))
                            (global.get $TWO_PI))
                          (local.get $dtS))
                        (f64.const 0.15915494309189535))
                      (global.get $C045)))
                  (global.get $TWO_PI)))))))

      (br_if $post_loop (i32.lt_s (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n)))))
)

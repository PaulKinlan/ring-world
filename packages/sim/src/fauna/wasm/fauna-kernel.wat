;; Zero-import WebAssembly kernel for packages/sim/src/fauna/steering.ts.
;; Accelerates toroidal deltaPosS projection, 16x16 spatial-hash binning,
;; 3x3 boid separation/alignment/cohesion, home-herd tether, and behavior steering
;; strictly inside <= 4,096 B so synchronous WebAssembly.Module compilation succeeds everywhere.
;;
;; Memory layout (single 64 KiB page):
;;   0x0000 .. 0x01FF : gridHead      i16[256]  (512 B)
;;   0x0200 .. 0x037F : gridNext      i16[192]  (384 B)
;;   0x0400 .. 0x06FF : relS          f32[192]  (768 B)
;;   0x0700 .. 0x09FF : relU          f32[192]  (768 B)
;;   0x0A00 .. 0x0FFF : bufTs0        f64[192] (1536 B)
;;   0x1000 .. 0x12FF : bufS          f32[192]  (768 B)
;;   0x1300 .. 0x18FF : bufU          f64[192] (1536 B)
;;   0x1900 .. 0x1BFF : bufVelS       f32[192]  (768 B)
;;   0x1C00 .. 0x1EFF : bufVelU       f32[192]  (768 B)
;;   0x1F00 .. 0x207F : bufSpeciesId  u16[192]  (384 B)
;;   0x2080 .. 0x21FF : bufHerdIdx    u16[192]  (384 B)
;;   0x2200 .. 0x24FF : bufSeed       u32[192]  (768 B)
;;   0x2500 .. 0x273F : herdAnchorTs0 f64[72]   (576 B)
;;   0x2740 .. 0x285F : herdAnchorS   f32[72]   (288 B)
;;   0x2880 .. 0x2ABF : herdAnchorU   f64[72]   (576 B)
;;   0x2AC0 .. 0x2BDF : herdFleeTimer f32[72]   (288 B)
;;   0x2C00 .. 0x2DFF : spCruiseSpeed f64[64]   (512 B)  [offset=11264]
;;   0x2E00 .. 0x2FFF : spBodyLen     f64[64]   (512 B)  [offset=11776]
;;   0x3000 .. 0x303F : spBodyPlan    u8[64]     (64 B)  [offset=12288]
;;   0x3040 .. 0x307F : spActivity    u8[64]     (64 B)  [offset=12352]
;;   0x3080 .. 0x367F : outSteerS     f64[192] (1536 B)  [offset=12416]
;;   0x3680 .. 0x3C7F : outSteerU     f64[192] (1536 B)  [offset=13952]
;;   0x3C80 .. 0x427F : outTargetSpd  f64[192] (1536 B)  [offset=15488]
;;   0x4280 .. 0x433F : outBehavior   u8[192]   (192 B)  [offset=17024]

(module
  (memory (export "memory") 1)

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
    (local.set $dt (f64.sub (local.get $bTs0) (local.get $aTs0)))
    (local.set $dt
      (f64.sub
        (local.get $dt)
        (f64.mul (f64.trunc (f64.div (local.get $dt) (local.get $tiles))) (local.get $tiles))))
    (if (f64.gt (local.get $dt) (local.get $halfTiles))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))
    (local.set $d
      (f64.add
        (f64.mul (local.get $dt) (f64.const 64.0))
        (f64.sub (local.get $bS) (local.get $aS))))
    (local.set $d
      (f64.sub
        (local.get $d)
        (f64.mul (f64.trunc (f64.div (local.get $d) (local.get $c))) (local.get $c))))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $c))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $c)))))))
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $d))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (local.get $m)))))
    (if (f64.ge (local.get $r) (local.get $m))
      (then (local.set $r (f64.sub (local.get $r) (local.get $m)))))
    (if (result f64) (f64.eq (local.get $r) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $r))))

  (func $bucket_coord (param $v f64) (result i32)
    (local $scaled f64)
    (local.set $scaled (f64.floor (f64.mul (f64.add (local.get $v) (f64.const 400.0)) (f64.const 0.02))))
    ;; Guard NaN/huge values so trunc_f64_s never traps on degenerate inputs.
    (if (result i32) (f64.eq (local.get $scaled) (local.get $scaled))
      (then
        (if (result i32) (f64.gt (f64.abs (local.get $scaled)) (f64.const 2147483000.0))
          (then (i32.const 0))
          (else (i32.and (i32.trunc_f64_s (local.get $scaled)) (i32.const 15)))))
      (else (i32.const 0))))

  (func (export "stepFaunaSteering")
    (param $n i32)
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
    (local $j i32)
    (local $jOff4 i32)
    (local $dsN f64)
    (local $duN f64)
    (local $d2 f64)
    (local $invD f64)
    (local $push f64)
    (local $homeS f64)
    (local $homeU f64)
    (local $steerS f64)
    (local $steerU f64)
    (local $invN f64)
    (local $bodyPlan i32)
    (local $activity i32)
    (local $cruise f64)
    (local $roosting i32)
    (local $calmPlayer i32)
    (local $fastPlayer i32)
    (local $alertRadius f64)
    (local $startled i32)
    (local $behavior i32)
    (local $targetSpeed f64)
    (local $dtBlend f64)
    (local $vS f64)
    (local $vU f64)
    (local $curSpd f64)
    (local $scale f64)
    (local $nextTs0 f64)
    (local $nextS f64)
    (local $carry f64)
    (local $f32S f64)
    (local $nextU f64)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $n) (i32.const 192))
      (then (local.set $n (i32.const 192))))

    (local.set $dtBlend (f64.min (f64.const 1.0) (f64.mul (local.get $dtS) (f64.const 3.5))))
    (local.set $halfC (f64.mul (local.get $circumferenceM) (f64.const 0.5)))
    (local.set $tiles (f64.div (local.get $circumferenceM) (f64.const 64.0)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $calmPlayer (f64.le (local.get $playerSpeedMps) (f64.const 1.2)))
    (local.set $fastPlayer (f64.gt (local.get $playerSpeedMps) (f64.const 3.2)))
    (local.set $alertRadius
      (select (f64.const 55.0) (f64.const 26.0) (local.get $fastPlayer)))

    ;; Fill gridHead[0..255] = -1 via 64 i64 stores (-1 = 0xffffffffffffffff).
    (local.set $i (i32.const 0))
    (loop $clear_grid
      (i64.store (local.get $i) (i64.const -1))
      (local.set $i (i32.add (local.get $i) (i32.const 8)))
      (br_if $clear_grid (i32.lt_u (local.get $i) (i32.const 512))))

    ;; Pass 1: project relative positions in f64, store f32 relS/relU, bin into 16x16 buckets.
    (local.set $i (i32.const 0))
    (loop $bin_loop
      (local.set $off2 (i32.shl (local.get $i) (i32.const 1)))
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (local.set $ds
        (call $delta_pos_s
          (local.get $playerTs0)
          (local.get $playerS)
          (f64.load offset=2560 (local.get $off8))
          (f64.promote_f32 (f32.load offset=4096 (local.get $off4)))
          (local.get $circumferenceM)
          (local.get $halfC)
          (local.get $tiles)
          (local.get $halfTiles)))
      (local.set $du
        (f64.sub
          (f64.load offset=4864 (local.get $off8))
          (local.get $playerU)))
      (f32.store offset=1024 (local.get $off4) (f32.demote_f64 (local.get $ds)))
      (f32.store offset=1792 (local.get $off4) (f32.demote_f64 (local.get $du)))
      (local.set $bucket
        (i32.shl
          (i32.or
            (i32.shl (call $bucket_coord (local.get $du)) (i32.const 4))
            (call $bucket_coord (local.get $ds)))
          (i32.const 1)))
      (i32.store16 offset=512 (local.get $off2) (i32.load16_s (local.get $bucket)))
      (i32.store16 (local.get $bucket) (local.get $i))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $bin_loop (i32.lt_s (local.get $i) (local.get $n))))

    ;; Pass 2: 3x3 boid forces, home tether, and behavior steering.
    (local.set $i (i32.const 0))
    (loop $steer_loop
      (local.set $off2 (i32.shl (local.get $i) (i32.const 1)))
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
      (local.set $spId (i32.load16_u offset=7936 (local.get $off2)))
      (if (i32.ge_u (local.get $spId) (local.get $speciesCount))
        (then
          (i32.store8 offset=17024 (local.get $i) (i32.const 255)))
        (else
          (local.set $herdIdx (i32.load16_u offset=8320 (local.get $off2)))
          (if (i32.ge_u (local.get $herdIdx) (i32.const 72))
            (then (local.set $herdIdx (i32.const 0))))
          (local.set $relS (f64.promote_f32 (f32.load offset=1024 (local.get $off4))))
          (local.set $relU (f64.promote_f32 (f32.load offset=1792 (local.get $off4))))
          (local.set $distSqPlayer
            (f64.add
              (f64.mul (local.get $relS) (local.get $relS))
              (f64.mul (local.get $relU) (local.get $relU))))
          (local.set $distPlayer
            (if (result f64) (f64.gt (local.get $distSqPlayer) (f64.const 1e-6))
              (then (f64.sqrt (local.get $distSqPlayer)))
              (else (f64.const 0.001))))

          (local.set $cgx (call $bucket_coord (local.get $relS)))
          (local.set $cgy (call $bucket_coord (local.get $relU)))
          (local.set $sepRadius
            (f64.max
              (f64.const 2.0)
              (f64.mul
                (f64.load offset=11776 (i32.shl (local.get $spId) (i32.const 3)))
                (f64.const 2.4))))
          (local.set $sepRadiusSq (f64.mul (local.get $sepRadius) (local.get $sepRadius)))
          (local.set $sepS (f64.const 0.0))
          (local.set $sepU (f64.const 0.0))
          (local.set $alignS (f64.const 0.0))
          (local.set $alignU (f64.const 0.0))
          (local.set $cohS (f64.const 0.0))
          (local.set $cohU (f64.const 0.0))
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
              (local.set $j (i32.load16_s (local.get $bucket)))
              (block $end_chain
                (loop $chain_loop
                  (br_if $end_chain (i32.eq (local.get $j) (i32.const -1)))
                  (if (i32.ne (local.get $j) (local.get $i))
                    (then
                      (local.set $jOff4 (i32.shl (local.get $j) (i32.const 2)))
                      (local.set $dsN
                        (f64.sub
                          (f64.promote_f32 (f32.load offset=1024 (local.get $jOff4)))
                          (local.get $relS)))
                      (local.set $duN
                        (f64.sub
                          (f64.promote_f32 (f32.load offset=1792 (local.get $jOff4)))
                          (local.get $relU)))
                      (local.set $d2
                        (f64.add
                          (f64.mul (local.get $dsN) (local.get $dsN))
                          (f64.mul (local.get $duN) (local.get $duN))))
                      (if
                        (i32.and
                          (f64.lt (local.get $d2) (local.get $sepRadiusSq))
                          (f64.gt (local.get $d2) (f64.const 1e-5)))
                        (then
                          (local.set $invD (f64.div (f64.const 1.0) (f64.sqrt (local.get $d2))))
                          (local.set $push
                            (f64.mul
                              (f64.sub (f64.mul (local.get $sepRadius) (local.get $invD)) (f64.const 1.0))
                              (f64.const 2.5)))
                          (local.set $sepS
                            (f64.sub (local.get $sepS) (f64.mul (f64.mul (local.get $dsN) (local.get $invD)) (local.get $push))))
                          (local.set $sepU
                            (f64.sub (local.get $sepU) (f64.mul (f64.mul (local.get $duN) (local.get $invD)) (local.get $push))))))
                      (if
                        (i32.and
                          (f64.lt (local.get $d2) (f64.const 1024.0))
                          (i32.eq
                            (i32.load16_u offset=7936 (i32.shl (local.get $j) (i32.const 1)))
                            (local.get $spId)))
                        (then
                          (local.set $alignS
                            (f64.add (local.get $alignS) (f64.promote_f32 (f32.load offset=6400 (local.get $jOff4)))))
                          (local.set $alignU
                            (f64.add (local.get $alignU) (f64.promote_f32 (f32.load offset=7168 (local.get $jOff4)))))
                          (local.set $cohS (f64.add (local.get $cohS) (local.get $dsN)))
                          (local.set $cohU (f64.add (local.get $cohU) (local.get $duN)))
                          (local.set $flockN (i32.add (local.get $flockN) (i32.const 1)))))))
                  (local.set $j (i32.load16_s offset=512 (i32.shl (local.get $j) (i32.const 1))))
                  (br $chain_loop)))
              (local.set $dx (i32.add (local.get $dx) (i32.const 1)))
              (br_if $dx_loop (i32.le_s (local.get $dx) (i32.const 1))))
            (local.set $dy (i32.add (local.get $dy) (i32.const 1)))
            (br_if $dy_loop (i32.le_s (local.get $dy) (i32.const 1))))

          ;; Home tether (herdIdx -> herdAnchorTs0/S/U).
          (local.set $homeS
            (call $delta_pos_s
              (f64.load offset=2560 (local.get $off8))
              (f64.promote_f32 (f32.load offset=4096 (local.get $off4)))
              (f64.load offset=9472 (i32.shl (local.get $herdIdx) (i32.const 3)))
              (f64.promote_f32 (f32.load offset=10048 (i32.shl (local.get $herdIdx) (i32.const 2))))
              (local.get $circumferenceM)
              (local.get $halfC)
              (local.get $tiles)
              (local.get $halfTiles)))
          (local.set $homeU
            (f64.sub
              (f64.load offset=10368 (i32.shl (local.get $herdIdx) (i32.const 3)))
              (f64.load offset=4864 (local.get $off8))))

          (local.set $steerS
            (f64.add
              (f64.mul (local.get $sepS) (f64.const 2.2))
              (f64.mul (local.get $homeS) (f64.const 0.08))))
          (local.set $steerU
            (f64.add
              (f64.mul (local.get $sepU) (f64.const 2.2))
              (f64.mul (local.get $homeU) (f64.const 0.08))))
          (if (i32.gt_s (local.get $flockN) (i32.const 0))
            (then
              (local.set $invN (f64.div (f64.const 1.0) (f64.convert_i32_s (local.get $flockN))))
              (local.set $steerS
                (f64.add
                  (local.get $steerS)
                  (f64.add
                    (f64.mul (f64.mul (local.get $alignS) (local.get $invN)) (f64.const 0.35))
                    (f64.mul (f64.mul (local.get $cohS) (local.get $invN)) (f64.const 0.14)))))
              (local.set $steerU
                (f64.add
                  (local.get $steerU)
                  (f64.add
                    (f64.mul (f64.mul (local.get $alignU) (local.get $invN)) (f64.const 0.35))
                    (f64.mul (f64.mul (local.get $cohU) (local.get $invN)) (f64.const 0.14)))))))

          ;; Circadian activity & behavior selection.
          (local.set $cruise (f64.load offset=11264 (i32.shl (local.get $spId) (i32.const 3))))
          (local.set $bodyPlan (i32.load8_u offset=12288 (local.get $spId)))
          (local.set $activity (i32.load8_u offset=12352 (local.get $spId)))
          (local.set $roosting
            (i32.or
              (i32.and (i32.eq (local.get $activity) (i32.const 0)) (f64.lt (local.get $sunDotUp) (f64.const -0.05)))
              (i32.and (i32.eq (local.get $activity) (i32.const 1)) (f64.gt (local.get $sunDotUp) (f64.const 0.2)))))
          (local.set $startled
            (i32.or
              (f64.gt (f64.promote_f32 (f32.load offset=10944 (i32.shl (local.get $herdIdx) (i32.const 2)))) (f64.const 0.0))
              (i32.and
                (f64.lt (local.get $distPlayer) (local.get $alertRadius))
                (i32.or (local.get $fastPlayer) (f64.gt (local.get $playerSpeedMps) (f64.const 2.2))))))

          (local.set $behavior (i32.const 1))
          (local.set $targetSpeed (local.get $cruise))

          (if (i32.eq (local.get $bodyPlan) (i32.const 4))
            (then
              (if
                (i32.and (f64.lt (local.get $distPlayer) (f64.const 22.0)) (local.get $calmPlayer))
                (then
                  (local.set $behavior (i32.const 3))
                  (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.35)))
                  (local.set $steerS
                    (f64.sub (local.get $steerS) (f64.mul (f64.div (local.get $relS) (local.get $distPlayer)) (f64.const 0.4))))
                  (local.set $steerU
                    (f64.sub (local.get $steerU) (f64.mul (f64.div (local.get $relU) (local.get $distPlayer)) (f64.const 0.4)))))
                (else
                  (local.set $behavior (i32.const 8)))))
            (else
              (if (local.get $startled)
                (then
                  (if (i32.eq (local.get $bodyPlan) (i32.const 1))
                    (then
                      (local.set $behavior (i32.const 7))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.15))))
                    (else
                      (local.set $behavior (i32.const 2))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 1.48)))
                      (local.set $steerS
                        (f64.add
                          (local.get $steerS)
                          (f64.mul
                            (f64.mul (f64.div (local.get $relS) (local.get $distPlayer)) (local.get $targetSpeed))
                            (f64.const 1.8))))
                      (local.set $steerU
                        (f64.add
                          (local.get $steerU)
                          (f64.mul
                            (f64.mul (f64.div (local.get $relU) (local.get $distPlayer)) (local.get $targetSpeed))
                            (f64.const 1.8)))))))
                (else
                  (if (local.get $roosting)
                    (then
                      (local.set $behavior (i32.const 4))
                      (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.12))))
                    (else
                      (if
                        (i32.and
                          (local.get $calmPlayer)
                          (i32.and (f64.lt (local.get $distPlayer) (f64.const 30.0)) (f64.gt (local.get $distPlayer) (f64.const 6.0))))
                        (then
                          (local.set $behavior (i32.const 3))
                          (local.set $targetSpeed (f64.mul (local.get $cruise) (f64.const 0.3)))
                          (local.set $steerS
                            (f64.sub (local.get $steerS) (f64.mul (f64.div (local.get $relS) (local.get $distPlayer)) (f64.const 0.45))))
                          (local.set $steerU
                            (f64.sub (local.get $steerU) (f64.mul (f64.div (local.get $relU) (local.get $distPlayer)) (f64.const 0.45)))))
                        (else
                          (if (i32.eq (local.get $bodyPlan) (i32.const 2))
                            (then (local.set $behavior (i32.const 5)))
                            (else
                              (if (i32.eq (local.get $bodyPlan) (i32.const 3))
                                (then (local.set $behavior (i32.const 6)))
                                (else
                                  (if (i32.eq (local.get $bodyPlan) (i32.const 0))
                                    (then
                                      (if
                                        (i32.eq
                                          (i32.and
                                            (i32.xor
                                              (i32.load offset=8704 (local.get $off4))
                                              (i32.shr_s (local.get $tickSeq) (i32.const 7)))
                                            (i32.const 3))
                                          (i32.const 0))
                                        (then
                                          (local.set $behavior (i32.const 0))
                                          (local.set $targetSpeed (f64.mul (local.get $targetSpeed) (f64.const 0.28)))))))))))))))))))

          ;; Integrate velocity & horizontal ring/U position when curSpd > 1e-4.
          (local.set $vS
            (f64.add
              (f64.promote_f32 (f32.load offset=6400 (local.get $off4)))
              (f64.mul (f64.mul (local.get $steerS) (local.get $dtS)) (f64.const 2.4))))
          (local.set $vU
            (f64.add
              (f64.promote_f32 (f32.load offset=7168 (local.get $off4)))
              (f64.mul (f64.mul (local.get $steerU) (local.get $dtS)) (f64.const 2.4))))
          (local.set $curSpd
            (f64.sqrt
              (f64.add
                (f64.mul (local.get $vS) (local.get $vS))
                (f64.mul (local.get $vU) (local.get $vU)))))
          (if (f64.gt (local.get $curSpd) (f64.const 1e-4))
            (then
              (local.set $scale
                (f64.div
                  (f64.add
                    (local.get $curSpd)
                    (f64.mul (f64.sub (local.get $targetSpeed) (local.get $curSpd)) (local.get $dtBlend)))
                  (local.get $curSpd)))
              (local.set $vS (f64.mul (local.get $vS) (local.get $scale)))
              (local.set $vU (f64.mul (local.get $vU) (local.get $scale)))
              (if
                (i32.eqz
                  (i32.and
                    (f64.eq (f64.sub (local.get $vS) (local.get $vS)) (f64.const 0.0))
                    (f64.eq (f64.sub (local.get $vU) (local.get $vU)) (f64.const 0.0))))
                (then
                  (local.set $vS (local.get $targetSpeed))
                  (local.set $vU (f64.const 0.0))))

              (local.set $nextTs0 (f64.load offset=2560 (local.get $off8)))
              (local.set $nextS
                (f64.add
                  (f64.promote_f32 (f32.load offset=4096 (local.get $off4)))
                  (f64.mul (local.get $vS) (local.get $dtS))))
              (if (i32.or (f64.lt (local.get $nextS) (f64.const 0.0)) (f64.ge (local.get $nextS) (f64.const 64.0)))
                (then
                  (local.set $carry (f64.floor (f64.div (local.get $nextS) (f64.const 64.0))))
                  (local.set $nextS (call $floor_mod (local.get $nextS) (f64.const 64.0)))
                  (local.set $nextTs0
                    (call $floor_mod
                      (f64.add (local.get $nextTs0) (local.get $carry))
                      (local.get $tilesAround0)))))
              (local.set $f32S (f64.promote_f32 (f32.demote_f64 (local.get $nextS))))
              (if (f64.ge (local.get $f32S) (f64.const 64.0))
                (then
                  (local.set $f32S (f64.const 0.0))
                  (local.set $nextTs0
                    (call $floor_mod (f64.add (local.get $nextTs0) (f64.const 1.0)) (local.get $tilesAround0))))
                (else
                  (if (i32.or (f64.lt (local.get $f32S) (f64.const 0.0)) (f64.ne (local.get $f32S) (local.get $f32S)))
                    (then (local.set $f32S (f64.const 0.0))))))
              (f64.store offset=2560 (local.get $off8) (local.get $nextTs0))
              (f32.store offset=4096 (local.get $off4) (f32.demote_f64 (local.get $f32S)))

              (local.set $nextU
                (f64.add (f64.load offset=4864 (local.get $off8)) (f64.mul (local.get $vU) (local.get $dtS))))
              (if (f64.lt (local.get $nextU) (f64.neg (local.get $maxU)))
                (then
                  (local.set $nextU (f64.neg (local.get $maxU)))
                  (local.set $vU (f64.abs (local.get $vU))))
                (else
                  (if (f64.gt (local.get $nextU) (local.get $maxU))
                    (then
                      (local.set $nextU (local.get $maxU))
                      (local.set $vU (f64.neg (f64.abs (local.get $vU))))))))
              (f64.store offset=4864 (local.get $off8) (local.get $nextU))
              (f64.store offset=12416 (local.get $off8) (local.get $vS))
              (f64.store offset=13952 (local.get $off8) (local.get $vU))
              (f64.store offset=15488 (local.get $off8)
                (f64.sqrt
                  (f64.add (f64.mul (local.get $vS) (local.get $vS)) (f64.mul (local.get $vU) (local.get $vU)))))
              (i32.store8 offset=17024 (local.get $i) (local.get $behavior)))
            (else
              (f64.store offset=12416 (local.get $off8) (local.get $steerS))
              (f64.store offset=13952 (local.get $off8) (local.get $steerU))
              (f64.store offset=15488 (local.get $off8) (local.get $targetSpeed))
              (i32.store8 offset=17024 (local.get $i) (i32.or (local.get $behavior) (i32.const 128)))))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $steer_loop (i32.lt_s (local.get $i) (local.get $n)))))
)

;; Zero-import synchronous WAT/WASM herd steering & ecology-gradient kernel for
;; `packages/sim/src/fauna/` (`advanceHerds`, `mapEcoCells`, `steerHerds`).
;; Strictly <= 4,096 B, 0 imports, static 1-page memory (64 KiB, 0 memory.grow), 0-ULP vs TS.
;;
;; Memory layout (single static 64 KiB page):
;;   0x0000 .. 0x023F : herdAnchorTs0   f64[72]   (576 B)  [offset=0]
;;   0x0240 .. 0x035F : herdAnchorS     f32[72]   (288 B)  [offset=576]
;;   0x0360 .. 0x059F : herdAnchorU     f64[72]   (576 B)  [offset=864]
;;   0x05A0 .. 0x06BF : herdHeading     f32[72]   (288 B)  [offset=1440]
;;   0x06C0 .. 0x07DF : herdFleeTimer   f32[72]   (288 B)  [offset=1728]
;;   0x07E0 .. 0x08FF : herdBeckonTimer f32[72]   (288 B)  [offset=2016]
;;   0x0900 .. 0x098F : herdSpeciesId   u16[72]   (144 B)  [offset=2304]
;;   0x09A0 .. 0x0ABF : herdSeed        u32[72]   (288 B)  [offset=2464]
;;   0x0B00 .. 0x0CFF : spCruise        f64[64]   (512 B)  [offset=2816]
;;   0x0D00 .. 0x0EFF : spSeasonPeak    f64[64]   (512 B)  [offset=3328]
;;   0x0F00 .. 0x10FF : spPrefTemp      f64[64]   (512 B)  [offset=3840]
;;   0x1100 .. 0x12FF : spPrefMoist     f64[64]   (512 B)  [offset=4352]
;;   0x1300 .. 0x14FF : spSeedAngle     f64[64]   (512 B)  [offset=4864]
;;   0x1500 .. 0x153F : spBodyPlan      u8[64]     (64 B)  [offset=5376]
;;   0x1540 .. 0x157F : spActivity      u8[64]     (64 B)  [offset=5440]
;;   0x1580 .. 0x15FF : spEcoSlot       i16[64]   (128 B)  [offset=5504]
;;   0x1600 .. 0x1A7F : uniqueCellId    i32[288] (1152 B)  [offset=5632]
;;   0x1A80 .. 0x1CBF : herdNbrUIdx     u16[288]  (576 B)  [offset=6784]
;;   0x1CC0 .. 0x1EFF : herdGuildQ16    u16[288]  (576 B)  [offset=7360]
;;   0x1F00 .. 0x213F : herdSpanScale   f64[72]   (576 B)  [offset=7936]
;;   0x2200 .. 0x2AFF : ecoCellTotalBio f64[288] (2304 B)  [offset=8704]
;;   0x2B00 .. 0x2D3F : ecoCellDmgQ16   u16[288]  (576 B)  [offset=11008]
;;   0x2E00 .. 0x2F0F : params          f64[34]   (272 B)  [offset=11776]
;;     [0]dtS [1]C [2]safeHalfW [3]tilesAround0 [4]boundU [5]seasonPhase [6]migBiasRad
;;     [7]gliderPushS [8]gliderPushU [9]gliderMul [10]groundPushS [11]groundPushU [12]groundMul
;;     [13]burrowWetMul [14]lastBiomeTempC [15]lastBiomeWetness [16]turnRate
;;     [17]beckonTs0 [18]beckonS [19]beckonU [20]beckonStandoffM [21]advDtS [22]advBoundU
;;     [23]optBPairs [24]hasBeckonOrigin [25]hasBeckonArr [26]ecoCols [27]ecoRows [28]ecoSpCount
;;     [29..31]actMul[diurnal=0, nocturnal=1, crepuscular=2] [32]gliderMistMul
;;   0x3000 .. 0x31FF : hashHead        i16[256]  (512 B)  [offset=12288]
;;   0x3200 .. 0x343F : hashNext        i16[288]  (576 B)  [offset=12800]

(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0.0))
  (global $ONE f64 (f64.const 1.0))
  (global $HALF f64 (f64.const 0.5))
  (global $C64 f64 (f64.const 64.0))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $QMAX f64 (f64.const 65535.0))
  (global $PBASE i32 (i32.const 11776))

  (func $is_fin (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (global.get $Z)))

  (func $fin_or_z (param $x f64) (result f64)
    (select (local.get $x) (global.get $Z) (call $is_fin (local.get $x))))

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (f64.max (local.get $lo) (f64.min (local.get $hi) (local.get $v))))

  (func $frem (param $x f64) (param $m f64) (result f64)
    (f64.sub (local.get $x) (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $m))) (local.get $m))))

  (func $floor_mod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (if (i32.and (f64.ge (local.get $x) (global.get $Z)) (f64.lt (local.get $x) (local.get $m)))
      (then (return (select (global.get $Z) (local.get $x) (f64.eq (local.get $x) (global.get $Z))))))
    (if (f64.eq (local.tee $r (call $frem (local.get $x) (local.get $m))) (global.get $Z))
      (then (return (global.get $Z))))
    (if (f64.lt (local.get $r) (global.get $Z))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $m)))
        (if (f64.ge (local.get $r) (local.get $m))
          (then (return (global.get $Z))))))
    (local.get $r))

  (func $wrap_pi (param $a f64) (result f64)
    (local $d f64)
    (if (f64.lt (f64.abs (local.get $a)) (global.get $TWO_PI))
      (then (local.set $d (f64.add (local.get $a) (global.get $Z))))
      (else
        (if (i32.eqz (call $is_fin (local.get $a))) (then (return (global.get $Z))))
        (local.set $d (call $frem (local.get $a) (global.get $TWO_PI)))))
    (if (f64.ge (local.get $d) (global.get $PI))
      (then (local.set $d (f64.sub (local.get $d) (global.get $TWO_PI))))
      (else
        (if (f64.lt (local.get $d) (f64.neg (global.get $PI)))
          (then (local.set $d (f64.add (local.get $d) (global.get $TWO_PI)))))))
    (select (local.get $d) (global.get $Z) (call $is_fin (local.get $d))))

  (func $norm_tile_s (param $i i32) (param $rawS f64) (param $tilesAround0 f64)
    (local $off4 i32)
    (local $off8 i32)
    (local $rawTs0 f64)
    (local $nextTs0 f64)
    (local $nextS f64)
    (local $f32S f64)
    (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
    (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
    (local.set $rawTs0 (f64.load offset=0 (local.get $off8)))
    (local.set $nextTs0
      (if (result f64) (call $is_fin (local.get $rawTs0))
        (then (call $floor_mod (local.get $rawTs0) (local.get $tilesAround0)))
        (else (global.get $Z))))
    (local.set $nextS (call $fin_or_z (local.get $rawS)))
    (if (i32.or (f64.lt (local.get $nextS) (global.get $Z)) (f64.ge (local.get $nextS) (global.get $C64)))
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
        (if (i32.or (f64.lt (local.get $f32S) (global.get $Z)) (i32.eqz (call $is_fin (local.get $f32S))))
          (then (local.set $f32S (global.get $Z))))))
    (f64.store offset=0 (local.get $off8) (call $fin_or_z (local.get $nextTs0)))
    (f32.store offset=576 (local.get $off4) (f32.demote_f64 (local.get $f32S))))

  (func $det_hypot2 (param $a f64) (param $b f64) (result f64)
    (local $d2 f64)
    (local $ax f64)
    (local $ay f64)
    (local $m f64)
    (if (f64.eq (local.tee $d2 (f64.add (f64.mul (local.get $a) (local.get $a)) (f64.mul (local.get $b) (local.get $b)))) (global.get $Z))
      (then (return (global.get $Z))))
    (if (i32.and (call $is_fin (local.get $d2)) (f64.gt (local.get $d2) (global.get $Z)))
      (then (return (f64.sqrt (local.get $d2)))))
    (if (f64.eq (local.tee $m (f64.max (local.tee $ax (f64.abs (local.get $a))) (local.tee $ay (f64.abs (local.get $b))))) (global.get $Z))
      (then (return (global.get $Z))))
    (local.set $ax (f64.div (local.get $ax) (local.get $m)))
    (local.set $ay (f64.div (local.get $ay) (local.get $m)))
    (f64.mul (local.get $m) (f64.sqrt (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay))))))

  ;; Exact single-reduction Cody-Waite (sin, cos) matching det-trig.ts:faunaSinCos (0-ULP).
  (func $det_sincos (param $xIn f64) (result f64 f64)
    (local $x f64)
    (local $q f64)
    (local $r f64)
    (local $quad i32)
    (local $z f64)
    (local $sPoly f64)
    (local $cPoly f64)
    (local $vSin f64)
    (local $vCos f64)
    (if (i32.eqz (call $is_fin (local.get $xIn))) (then (return (global.get $Z) (global.get $Z))))
    (if (f64.gt (f64.abs (local.tee $x (local.get $xIn))) (f64.promote_f32 (f32.const 10000000.0)))
      (then (local.set $x (call $floor_mod (local.get $x) (global.get $TWO_PI)))))
    (local.set $q (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.6366197723675814)) (global.get $HALF))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $q) (f64.const 1.5707963267341256)))
        (f64.mul (local.get $q) (f64.const 6.077100506506192e-11))))
    (local.set $quad (i32.and (i32.trunc_f64_s (local.get $q)) (i32.const 3)))
    (local.set $z (f64.mul (local.get $r) (local.get $r)))
    (local.set $sPoly
      (f64.add (local.get $r)
        (f64.mul (f64.mul (local.get $r) (local.get $z))
          (f64.add (f64.const -0.16666666666666632)
            (f64.mul (local.get $z)
              (f64.add (f64.const 0.00833333333332249)
                (f64.mul (local.get $z)
                  (f64.add (f64.const -0.0001984126982985795)
                    (f64.mul (local.get $z) (f64.const 0.0000027557313707070068))))))))))
    (local.set $cPoly
      (f64.add
        (f64.sub (global.get $ONE) (f64.mul (global.get $HALF) (local.get $z)))
        (f64.mul (f64.mul (local.get $z) (local.get $z))
          (f64.add (f64.const 0.0416666666666666)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.001388888888887411)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 0.00002480158728947673)
                    (f64.mul (local.get $z) (f64.const -2.7557314351390663e-7))))))))))
    (local.set $vSin (select (local.get $cPoly) (local.get $sPoly) (i32.and (local.get $quad) (i32.const 1))))
    (local.set $vCos (select (local.get $sPoly) (local.get $cPoly) (i32.and (local.get $quad) (i32.const 1))))
    (select (f64.neg (local.get $vSin)) (local.get $vSin) (i32.and (local.get $quad) (i32.const 2)))
    (select (f64.neg (local.get $vCos)) (local.get $vCos) (i32.and (i32.add (local.get $quad) (i32.const 1)) (i32.const 2))))

  ;; Exact atan2 matching det-trig.ts (0-ULP).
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
      (then (local.set $a (f64.sub (global.get $PI) (local.get $a)))))
    (if (f64.lt (local.get $y) (global.get $Z))
      (then (local.set $a (f64.neg (local.get $a)))))
    (select (global.get $Z) (local.get $a) (f64.eq (local.get $a) (global.get $Z))))

  ;; Fast-path 0-ULP deltaPosS matching @arcward/core:deltaPosS.
  (func $delta_pos_s
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $c f64) (result f64)
    (local $tiles f64)
    (local $halfC f64)
    (local $halfTiles f64)
    (local $dt f64)
    (local $d f64)
    (local.set $tiles (f64.div (local.get $c) (global.get $C64)))
    (local.set $halfC (f64.mul (local.get $c) (global.get $HALF)))
    (local.set $halfTiles (f64.mul (local.get $tiles) (global.get $HALF)))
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

  ;; Matches option-b.ts:isFaunaWindowStripS(ring, absSM, 0.015).
  (func $optb_band_hit (param $u f64) (param $pairs f64) (result i32)
    (if (f64.lt (local.get $u) (global.get $Z))
      (then (local.set $u (f64.add (local.get $u) (global.get $ONE))))
      (else (if (f64.ge (local.get $u) (global.get $ONE))
        (then (local.set $u (f64.sub (local.get $u) (global.get $ONE)))))))
    (if (f64.eq (local.get $u) (global.get $ONE)) (then (local.set $u (global.get $Z))))
    (f64.ge (call $floor_mod (f64.mul (local.get $u) (local.get $pairs)) (global.get $ONE)) (global.get $HALF)))

  (func $is_optb_win (param $absSM f64) (param $c f64) (param $pairs f64) (result i32)
    (local $sNorm f64)
    (if (i32.or (f64.le (local.get $pairs) (global.get $Z)) (i32.eqz (call $is_fin (local.get $absSM))))
      (then (return (i32.const 0))))
    (local.set $sNorm (call $floor_mod (f64.div (local.get $absSM) (local.get $c)) (global.get $ONE)))
    (if (call $optb_band_hit (local.get $sNorm) (local.get $pairs)) (then (return (i32.const 1))))
    (if (call $optb_band_hit (f64.sub (local.get $sNorm) (f64.const 0.015)) (local.get $pairs)) (then (return (i32.const 1))))
    (call $optb_band_hit (f64.add (local.get $sNorm) (f64.const 0.015)) (local.get $pairs)))

  (func $try_step_anchor
    (param $h i32) (param $curTs0 f64) (param $nextS f64) (param $nextU f64)
    (param $bodyPlan i32) (param $c f64) (param $tiles f64) (param $optBPairs f64)
    (if
      (i32.or
        (i32.eq (local.get $bodyPlan) (i32.const 3))
        (i32.eqz (call $is_optb_win (f64.add (f64.mul (local.get $curTs0) (global.get $C64)) (local.get $nextS)) (local.get $c) (local.get $optBPairs))))
      (then
        (call $norm_tile_s (local.get $h) (local.get $nextS) (local.get $tiles))
        (f64.store offset=864 (i32.shl (local.get $h) (i32.const 3)) (local.get $nextU)))))

  (func $intern_cell (param $cellId i32) (param $uCountPtr i32) (result i32)
    (local $bucket i32)
    (local $cur i32)
    (local $u i32)
    (local.set $bucket (i32.and (i32.mul (local.get $cellId) (i32.const 2654435761)) (i32.const 255)))
    (local.set $cur (i32.load16_s offset=12288 (i32.shl (local.get $bucket) (i32.const 1))))
    (loop $probe
      (if (i32.ge_s (local.get $cur) (i32.const 0))
        (then
          (if (i32.eq (i32.load offset=5632 (i32.shl (local.get $cur) (i32.const 2))) (local.get $cellId))
            (then (return (local.get $cur))))
          (local.set $cur (i32.load16_s offset=12800 (i32.shl (local.get $cur) (i32.const 1))))
          (br $probe))))
    (local.set $u (i32.load (local.get $uCountPtr)))
    (i32.store offset=5632 (i32.shl (local.get $u) (i32.const 2)) (local.get $cellId))
    (i32.store16 offset=12800 (i32.shl (local.get $u) (i32.const 1))
      (i32.load16_s offset=12288 (i32.shl (local.get $bucket) (i32.const 1))))
    (i32.store16 offset=12288 (i32.shl (local.get $bucket) (i32.const 1)) (local.get $u))
    (i32.store (local.get $uCountPtr) (i32.add (local.get $u) (i32.const 1)))
    (local.get $u))

  (func $eco_pair_diff (param $hBase i32) (param $slotOff i32) (param $hasGuild i32) (result f64)
    (local $p i32)
    (local $u0 i32)
    (local $u1 i32)
    (local $vBio v128)
    (local $vQmax v128)
    (local $vDmg v128)
    (local $vGuild v128)
    (local $vOut v128)
    (local.set $p (i32.add (local.get $hBase) (local.get $slotOff)))
    (local.set $u0 (i32.load16_u offset=6784 (local.get $p)))
    (local.set $u1 (i32.load16_u offset=6784 (i32.add (local.get $p) (i32.const 2))))
    (local.set $vQmax (f64x2.splat (global.get $QMAX)))
    (local.set $vBio
      (v128.load64_lane offset=8704 1
        (i32.shl (local.get $u1) (i32.const 3))
        (v128.load64_zero offset=8704 (i32.shl (local.get $u0) (i32.const 3)))))
    (local.set $vDmg
      (f64x2.convert_low_i32x4_u
        (i32x4.replace_lane 1
          (i32x4.splat (i32.load16_u offset=11008 (i32.shl (local.get $u0) (i32.const 1))))
          (i32.load16_u offset=11008 (i32.shl (local.get $u1) (i32.const 1))))))
    (local.set $vDmg
      (f64x2.sub (f64x2.splat (global.get $ONE))
        (f64x2.mul (f64x2.splat (f64.const 0.75)) (f64x2.div (local.get $vDmg) (local.get $vQmax)))))
    (if (local.get $hasGuild)
      (then
        (local.set $vGuild
          (f64x2.div
            (f64x2.convert_low_i32x4_u
              (i32x4.replace_lane 1
                (i32x4.splat (i32.load16_u offset=7360 (local.get $p)))
                (i32.load16_u offset=7360 (i32.add (local.get $p) (i32.const 2)))))
            (local.get $vQmax)))
        (local.set $vBio
          (f64x2.add
            (f64x2.mul (local.get $vGuild) (f64x2.splat (f64.const 0.7)))
            (f64x2.mul (local.get $vBio) (f64x2.splat (f64.const 0.3)))))))
    (local.set $vOut (f64x2.mul (local.get $vBio) (local.get $vDmg)))
    (f64.sub (f64x2.extract_lane 0 (local.get $vOut)) (f64x2.extract_lane 1 (local.get $vOut))))

  ;; Export 1: advanceHerds(hCount, spCount)
  (func $advance_herds (export "advanceHerds") (param $hCount i32) (param $spCount i32)
    (local $h i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $spId i32)
    (local $dtS f64)
    (local $tiles f64)
    (local $boundU f64)
    (local $drift f64)
    (local $hd f64)
    (local $sinV f64)
    (local $cosV f64)
    (local $nextS f64)
    (local $nextU f64)
    (local $vDt v128)
    (local $vZ v128)
    (local $vT v128)

    (if (i32.le_s (local.get $hCount) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $hCount) (i32.const 72)) (then (local.set $hCount (i32.const 72))))
    (local.set $tiles (f64.load offset=24 (global.get $PBASE)))
    (local.set $dtS (f64.load offset=168 (global.get $PBASE)))
    (local.set $boundU (f64.load offset=176 (global.get $PBASE)))

    ;; Fixed-width v128 f64x2 SIMD flee-timer countdown (2 herds/iter, exact 0-ULP; runtime copies 0..hCount).
    (local.set $vDt (f64x2.splat (local.get $dtS)))
    (local.set $vZ (f64x2.splat (global.get $Z)))
    (local.set $h (i32.const 0))
    (loop $flee_simd
      (local.set $off4 (i32.shl (local.get $h) (i32.const 2)))
      (local.set $vT (f64x2.promote_low_f32x4 (v128.load64_zero offset=1728 (local.get $off4))))
      (v128.store64_lane offset=1728 0 (local.get $off4)
        (f32x4.demote_f64x2_zero
          (v128.bitselect
            (f64x2.max (local.get $vZ) (f64x2.sub (local.get $vT) (local.get $vDt)))
            (local.get $vT)
            (f64x2.gt (local.get $vT) (local.get $vZ)))))
      (br_if $flee_simd (i32.lt_s (local.tee $h (i32.add (local.get $h) (i32.const 2))) (local.get $hCount))))

    (local.set $h (i32.const 0))
    (loop $adv_loop
      (local.set $off4 (i32.shl (local.get $h) (i32.const 2)))
      (local.set $off8 (i32.shl (local.get $h) (i32.const 3)))
      (if (i32.lt_u (local.tee $spId (i32.load16_u offset=2304 (i32.shl (local.get $h) (i32.const 1)))) (local.get $spCount))
        (then
          (local.set $drift (f64.load offset=2816 (i32.shl (local.get $spId) (i32.const 3))))
          (local.set $drift
            (select (f64.mul (local.get $drift) (f64.const 0.12)) (global.get $Z) (call $is_fin (local.get $drift))))
          (local.set $hd (call $fin_or_z (f64.promote_f32 (f32.load offset=1440 (local.get $off4)))))
          (call $det_sincos (local.get $hd))
          (local.set $cosV)
          (local.set $sinV)
          (local.set $vT
            (f64x2.mul
              (f64x2.mul
                (f64x2.replace_lane 1 (f64x2.splat (local.get $cosV)) (local.get $sinV))
                (f64x2.splat (local.get $drift)))
              (local.get $vDt)))
          (local.set $nextS
            (f64.add (f64.promote_f32 (f32.load offset=576 (local.get $off4))) (f64x2.extract_lane 0 (local.get $vT))))
          (call $norm_tile_s (local.get $h) (local.get $nextS) (local.get $tiles))
          (local.set $nextU
            (f64.add (call $fin_or_z (f64.load offset=864 (local.get $off8))) (f64x2.extract_lane 1 (local.get $vT))))
          (if (i32.eqz (call $is_fin (local.get $nextU)))
            (then
              (f64.store offset=864 (local.get $off8) (global.get $Z))
              (f32.store offset=1440 (local.get $off4) (f32.const 0.0)))
            (else
              (if (i32.or (f64.lt (local.get $nextU) (f64.neg (local.get $boundU))) (f64.gt (local.get $nextU) (local.get $boundU)))
                (then
                  (f32.store offset=1440 (local.get $off4) (f32.demote_f64 (call $wrap_pi (f64.neg (local.get $hd)))))
                  (f64.store offset=864 (local.get $off8) (call $clamp (local.get $nextU) (f64.neg (local.get $boundU)) (local.get $boundU))))
                (else (f64.store offset=864 (local.get $off8) (local.get $nextU))))))))
      (br_if $adv_loop (i32.lt_s (local.tee $h (i32.add (local.get $h) (i32.const 1))) (local.get $hCount)))))

  ;; Export 2: mapEcoCells(hCount)
  (func (export "mapEcoCells") (param $hCount i32) (result i32)
    (local $h i32)
    (local $cols i32)
    (local $rows i32)
    (local $colsF f64)
    (local $rowsF f64)
    (local $c f64)
    (local $safeHalfW f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $col i32)
    (local $row i32)
    (local $cPlus i32)
    (local $cMinus i32)
    (local $rPlus i32)
    (local $rMinus i32)
    (local $spanU i32)
    (local $base i32)
    (local $uCountPtr i32)

    (if (i32.le_s (local.get $hCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $hCount) (i32.const 72)) (then (local.set $hCount (i32.const 72))))
    (local.set $cols (i32.trunc_f64_s (local.tee $colsF (f64.load offset=208 (global.get $PBASE)))))
    (local.set $rows (i32.trunc_f64_s (local.tee $rowsF (f64.load offset=216 (global.get $PBASE)))))
    (if (i32.or (i32.le_s (local.get $cols) (i32.const 0)) (i32.le_s (local.get $rows) (i32.const 0)))
      (then (return (i32.const 0))))

    (local.set $c (f64.load offset=8 (global.get $PBASE)))
    (local.set $safeHalfW (f64.max (global.get $ONE) (f64.load offset=16 (global.get $PBASE))))
    (memory.fill (i32.const 12288) (i32.const 255) (i32.const 512))
    (local.set $uCountPtr (i32.const 13376))
    (i32.store (local.get $uCountPtr) (i32.const 0))

    (local.set $h (i32.const 0))
    (loop $map_loop
      (local.set $sNorm
        (call $fin_or_z
          (call $floor_mod
            (f64.div
              (f64.add (f64.mul (f64.load offset=0 (i32.shl (local.get $h) (i32.const 3))) (global.get $C64))
                (f64.promote_f32 (f32.load offset=576 (i32.shl (local.get $h) (i32.const 2)))))
              (local.get $c))
            (global.get $ONE))))
      (local.set $uNorm
        (call $fin_or_z
          (call $clamp (f64.div (f64.load offset=864 (i32.shl (local.get $h) (i32.const 3))) (local.get $safeHalfW)) (f64.const -1.0) (global.get $ONE))))
      (local.set $col
        (i32.trunc_f64_s
          (call $clamp (f64.floor (f64.mul (local.get $sNorm) (local.get $colsF))) (global.get $Z) (f64.convert_i32_s (i32.sub (local.get $cols) (i32.const 1))))))
      (local.set $row
        (i32.trunc_f64_s
          (call $clamp (f64.floor (f64.mul (f64.mul (f64.add (local.get $uNorm) (global.get $ONE)) (global.get $HALF)) (local.get $rowsF)))
            (global.get $Z) (f64.convert_i32_s (i32.sub (local.get $rows) (i32.const 1))))))

      (local.set $cPlus (select (i32.const 0) (i32.add (local.get $col) (i32.const 1)) (i32.ge_s (i32.add (local.get $col) (i32.const 1)) (local.get $cols))))
      (local.set $cMinus (select (i32.sub (local.get $cols) (i32.const 1)) (i32.sub (local.get $col) (i32.const 1)) (i32.le_s (local.get $col) (i32.const 0))))
      (local.set $rPlus (select (i32.add (local.get $row) (i32.const 1)) (i32.sub (local.get $rows) (i32.const 1)) (i32.lt_s (i32.add (local.get $row) (i32.const 1)) (local.get $rows))))
      (local.set $rMinus (select (i32.sub (local.get $row) (i32.const 1)) (i32.const 0) (i32.gt_s (local.get $row) (i32.const 0))))
      (local.set $spanU (i32.sub (local.get $rPlus) (local.get $rMinus)))
      (f64.store offset=7936 (i32.shl (local.get $h) (i32.const 3))
        (if (result f64) (i32.and (i32.gt_s (local.get $rows) (i32.const 1)) (i32.gt_s (local.get $spanU) (i32.const 0)))
          (then (f64.div (f64.const 2.0) (f64.convert_i32_s (local.get $spanU))))
          (else (global.get $Z))))

      (local.set $base (i32.shl (local.get $h) (i32.const 3)))
      (i32.store16 offset=6784 (local.get $base)
        (call $intern_cell (i32.add (i32.mul (local.get $cPlus) (local.get $rows)) (local.get $row)) (local.get $uCountPtr)))
      (i32.store16 offset=6786 (local.get $base)
        (call $intern_cell (i32.add (i32.mul (local.get $cMinus) (local.get $rows)) (local.get $row)) (local.get $uCountPtr)))
      (i32.store16 offset=6788 (local.get $base)
        (call $intern_cell (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $rPlus)) (local.get $uCountPtr)))
      (i32.store16 offset=6790 (local.get $base)
        (call $intern_cell (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $rMinus)) (local.get $uCountPtr)))

      (br_if $map_loop (i32.lt_s (local.tee $h (i32.add (local.get $h) (i32.const 1))) (local.get $hCount))))
    (i32.load (local.get $uCountPtr)))

  ;; Export 3: steerHerds(hCount, spCount, hasEco)
  (func $steer_herds (export "steerHerds") (param $hCount i32) (param $spCount i32) (param $hasEco i32)
    (local $h i32)
    (local $off4 i32)
    (local $off8 i32)
    (local $spId i32)
    (local $spOff8 i32)
    (local $bodyPlan i32)
    (local $act i32)
    (local $dtS f64)
    (local $c f64)
    (local $safeHalfW f64)
    (local $tiles f64)
    (local $boundU f64)
    (local $optBPairs f64)
    (local $hasBeckonOrigin i32)
    (local $hasBeckonArr i32)
    (local $beckonT f64)
    (local $fleeT f64)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $stepM f64)
    (local $curTs0 f64)
    (local $curS f64)
    (local $curU f64)
    (local $uNorm f64)
    (local $spPhase f64)
    (local $sinV f64)
    (local $cosV f64)
    (local $targetS f64)
    (local $targetU f64)
    (local $ecoSlot i32)
    (local $ecoSpCount i32)
    (local $hasGuild i32)
    (local $hBase i32)
    (local $spanScale f64)
    (local $g0 f64)
    (local $g1 f64)
    (local $diff f64)
    (local $weatherSpeedMul f64)
    (local $actMul f64)
    (local $curHeading f64)
    (local $nextHeading f64)
    (local $turnAlpha f64)
    (local $extraStepM f64)
    (local $p i32)
    (local $vG v128)

    (if (i32.le_s (local.get $hCount) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $hCount) (i32.const 72)) (then (local.set $hCount (i32.const 72))))
    (local.set $p (global.get $PBASE))

    (local.set $dtS (f64.load offset=0 (local.get $p)))
    (local.set $c (f64.load offset=8 (local.get $p)))
    (local.set $safeHalfW (f64.load offset=16 (local.get $p)))
    (local.set $tiles (f64.load offset=24 (local.get $p)))
    (local.set $boundU (f64.load offset=32 (local.get $p)))
    (local.set $optBPairs (f64.load offset=184 (local.get $p)))
    (local.set $hasBeckonOrigin (f64.ne (f64.load offset=192 (local.get $p)) (global.get $Z)))
    (local.set $hasBeckonArr (f64.ne (f64.load offset=200 (local.get $p)) (global.get $Z)))
    (local.set $ecoSpCount (i32.trunc_f64_s (f64.load offset=224 (local.get $p))))
    (local.set $turnAlpha (call $clamp (f64.mul (f64.load offset=128 (local.get $p)) (local.get $dtS)) (global.get $Z) (global.get $ONE)))

    (local.set $h (i32.const 0))
    (loop $steer_loop
      (block $next_herd
        (local.set $spId (i32.load16_u offset=2304 (i32.shl (local.get $h) (i32.const 1))))
        (if (i32.ge_u (local.get $spId) (local.get $spCount)) (then (br $next_herd)))
        (local.set $off4 (i32.shl (local.get $h) (i32.const 2)))
        (local.set $off8 (i32.shl (local.get $h) (i32.const 3)))
        (local.set $spOff8 (i32.shl (local.get $spId) (i32.const 3)))
        (local.set $bodyPlan (i32.load8_u offset=5376 (local.get $spId)))
        (local.set $curTs0 (f64.load offset=0 (local.get $off8)))
        (local.set $curS (f64.promote_f32 (f32.load offset=576 (local.get $off4))))
        (local.set $curU (f64.load offset=864 (local.get $off8)))
        (local.set $fleeT (f64.promote_f32 (f32.load offset=1728 (local.get $off4))))

        (if (local.get $hasBeckonArr)
          (then
            (if (f64.gt (local.tee $beckonT (f64.promote_f32 (f32.load offset=2016 (local.get $off4)))) (global.get $Z))
              (then
                (f32.store offset=2016 (local.get $off4)
                  (f32.demote_f64 (f64.max (global.get $Z) (f64.sub (local.get $beckonT) (local.get $dtS)))))
                (if (i32.and (local.get $hasBeckonOrigin) (f64.le (local.get $fleeT) (global.get $Z)))
                  (then
                    (local.set $ds
                      (call $delta_pos_s
                        (local.get $curTs0) (local.get $curS)
                        (f64.load offset=136 (local.get $p)) (f64.load offset=144 (local.get $p)) (local.get $c)))
                    (local.set $du (f64.sub (f64.load offset=152 (local.get $p)) (local.get $curU)))
                    (if (f64.gt (local.tee $dist (call $det_hypot2 (local.get $ds) (local.get $du)))
                          (f64.add (f64.load offset=160 (local.get $p)) (global.get $HALF)))
                      (then
                        (f32.store offset=1440 (local.get $off4)
                          (f32.demote_f64 (call $det_atan2 (local.get $du) (local.get $ds))))
                        (local.set $stepM
                          (f64.min (f64.sub (local.get $dist) (f64.load offset=160 (local.get $p)))
                            (f64.mul (f64.mul (f64.load offset=2816 (local.get $spOff8)) (f64.const 0.45)) (local.get $dtS))))
                        (call $try_step_anchor (local.get $h) (local.get $curTs0)
                          (f64.add (local.get $curS) (f64.mul (f64.div (local.get $ds) (local.get $dist)) (local.get $stepM)))
                          (call $clamp (f64.add (local.get $curU) (f64.mul (f64.div (local.get $du) (local.get $dist)) (local.get $stepM)))
                            (f64.neg (local.get $boundU)) (local.get $boundU))
                          (local.get $bodyPlan) (local.get $c) (local.get $tiles) (local.get $optBPairs))))))
                (br $next_herd)))))

        (if (f64.gt (local.get $fleeT) (global.get $Z)) (then (br $next_herd)))

        (local.set $uNorm (call $clamp (f64.div (local.get $curU) (local.get $safeHalfW)) (f64.const -1.0) (global.get $ONE)))
        (local.set $spPhase
          (f64.add
            (f64.add
              (f64.add
                (f64.mul (f64.sub (f64.load offset=40 (local.get $p)) (f64.load offset=3328 (local.get $spOff8))) (global.get $TWO_PI))
                (f64.load offset=48 (local.get $p)))
              (f64.load offset=4864 (local.get $spOff8)))
            (f64.mul
              (f64.sub (f64.mul (f64.div (f64.convert_i32_u (i32.and (i32.load offset=2464 (local.get $off4)) (i32.const 255))) (f64.const 255.0)) (f64.const 2.0))
                (global.get $ONE))
              (f64.const 0.22))))
        (call $det_sincos (local.get $spPhase))
        (local.set $targetS)
        (local.set $sinV)
        (local.set $targetU
          (f64.sub (f64.mul (local.get $sinV) (f64.const 0.65))
            (f64.mul (local.get $uNorm) (f64.const 0.45))))

        (if (local.get $hasEco)
          (then
            (local.set $ecoSlot (i32.load16_s offset=5504 (i32.shl (local.get $spId) (i32.const 1))))
            (local.set $hasGuild (i32.and (i32.ge_s (local.get $ecoSlot) (i32.const 0)) (i32.lt_s (local.get $ecoSlot) (local.get $ecoSpCount))))
            (local.set $hBase (i32.shl (local.get $h) (i32.const 3)))
            (local.set $g0
              (select (call $eco_pair_diff (local.get $hBase) (i32.const 0) (local.get $hasGuild))
                (global.get $Z) (f64.gt (f64.load offset=208 (local.get $p)) (global.get $ONE))))
            (local.set $g1
              (select
                (f64.mul (call $eco_pair_diff (local.get $hBase) (i32.const 4) (local.get $hasGuild)) (local.tee $spanScale (f64.load offset=7936 (local.get $off8))))
                (global.get $Z) (f64.ne (local.get $spanScale) (global.get $Z))))
            ;; Vectorized f64x2 clamp & accumulation of (g0, g1) onto (targetS, targetU).
            (local.set $vG (f64x2.replace_lane 1 (f64x2.splat (local.get $g0)) (local.get $g1)))
            (local.set $vG
              (f64x2.mul
                (v128.bitselect
                  (f64x2.max (f64x2.splat (f64.const -1.0)) (f64x2.min (f64x2.splat (global.get $ONE)) (local.get $vG)))
                  (f64x2.splat (global.get $Z))
                  (f64x2.eq (local.get $vG) (local.get $vG)))
                (f64x2.splat (f64.const 0.9))))
            (local.set $targetS (f64.add (local.get $targetS) (f64x2.extract_lane 0 (local.get $vG))))
            (local.set $targetU (f64.add (local.get $targetU) (f64x2.extract_lane 1 (local.get $vG))))))

        (if (f64.lt (local.tee $diff (f64.sub (f64.load offset=112 (local.get $p)) (f64.load offset=3840 (local.get $spOff8)))) (f64.const -4.0))
          (then
            (local.set $targetU (f64.add (local.get $targetU)
              (f64.mul (f64.neg (local.get $uNorm)) (f64.min (f64.const 0.8) (f64.mul (f64.sub (f64.neg (local.get $diff)) (f64.const 4.0)) (f64.const 0.08))))))))
        (if (i32.or (i32.eq (local.get $bodyPlan) (i32.const 1)) (i32.eq (local.get $bodyPlan) (i32.const 2)))
          (then
            (if (f64.lt (f64.sub (f64.load offset=120 (local.get $p)) (f64.load offset=4352 (local.get $spOff8))) (f64.const -0.25))
              (then (local.set $targetU (f64.add (local.get $targetU) (f64.mul (f64.neg (local.get $uNorm)) (f64.const 0.2))))))))

        ;; Precomputed wind & weather effects (v128 f64x2 paired load/add)
        (if (i32.eq (local.get $bodyPlan) (i32.const 3))
          (then
            (local.set $vG (v128.load offset=56 (local.get $p)))
            (local.set $weatherSpeedMul (f64.mul (f64.load offset=72 (local.get $p)) (f64.load offset=256 (local.get $p)))))
          (else
            (local.set $vG (f64x2.neg (v128.load offset=80 (local.get $p))))
            (local.set $weatherSpeedMul (f64.load offset=96 (local.get $p)))
            (if (i32.eq (local.get $bodyPlan) (i32.const 1))
              (then (local.set $weatherSpeedMul (f64.mul (local.get $weatherSpeedMul) (f64.load offset=104 (local.get $p))))))))
        (local.set $targetS (f64.add (local.get $targetS) (f64x2.extract_lane 0 (local.get $vG))))
        (local.set $targetU (f64.add (local.get $targetU) (f64x2.extract_lane 1 (local.get $vG))))

        (local.set $actMul
          (if (result f64) (i32.lt_u (local.tee $act (i32.load8_u offset=5440 (local.get $spId))) (i32.const 3))
            (then (f64.load offset=232 (i32.add (local.get $p) (i32.shl (local.get $act) (i32.const 3)))))
            (else (global.get $ONE))))

        (if (i32.and (i32.ne (local.get $bodyPlan) (i32.const 3)) (f64.gt (local.get $optBPairs) (global.get $Z)))
          (then
            (if
              (call $is_optb_win
                (f64.add (f64.add (f64.mul (local.get $curTs0) (global.get $C64)) (local.get $curS))
                  (select (f64.const 96.0) (f64.const -96.0) (f64.ge (local.get $targetS) (global.get $Z))))
                (local.get $c) (local.get $optBPairs))
              (then (local.set $targetS (f64.neg (local.get $targetS)))))))

        (local.set $curHeading (call $fin_or_z (f64.promote_f32 (f32.load offset=1440 (local.get $off4)))))
        (local.set $diff
          (if (result f64) (f64.gt (call $det_hypot2 (local.get $targetS) (local.get $targetU)) (f64.const 1e-4))
            (then (call $det_atan2 (local.get $targetU) (local.get $targetS)))
            (else (local.get $curHeading))))
        (local.set $nextHeading
          (call $wrap_pi
            (f64.add (local.get $curHeading)
              (f64.mul (call $wrap_pi (f64.sub (local.get $diff) (local.get $curHeading))) (local.get $turnAlpha)))))
        (f32.store offset=1440 (local.get $off4) (f32.demote_f64 (local.get $nextHeading)))

        (local.set $extraStepM
          (f64.mul
            (f64.mul
              (f64.sub (call $clamp (f64.mul (local.get $actMul) (local.get $weatherSpeedMul)) (f64.const 0.15) (f64.const 1.65)) (global.get $ONE))
              (f64.mul (f64.load offset=2816 (local.get $spOff8)) (f64.const 0.12)))
            (local.get $dtS)))
        (if (f64.gt (f64.abs (local.get $extraStepM)) (f64.const 1e-5))
          (then
            (call $det_sincos (local.get $nextHeading))
            (local.set $cosV)
            (local.set $sinV)
            (local.set $vG
              (f64x2.mul
                (f64x2.replace_lane 1 (f64x2.splat (local.get $cosV)) (local.get $sinV))
                (f64x2.splat (local.get $extraStepM))))
            (call $try_step_anchor (local.get $h) (local.get $curTs0)
              (f64.add (local.get $curS) (f64x2.extract_lane 0 (local.get $vG)))
              (call $clamp
                (f64.add (local.get $curU) (f64x2.extract_lane 1 (local.get $vG)))
                (f64.neg (local.get $boundU)) (local.get $boundU))
              (local.get $bodyPlan) (local.get $c) (local.get $tiles) (local.get $optBPairs)))))

      (br_if $steer_loop (i32.lt_s (local.tee $h (i32.add (local.get $h) (i32.const 1))) (local.get $hCount)))))

  ;; Export 4: fused steerAndAdvance(hCount, spCount, hasEco) eliminating the 2nd JS-WASM marshaling pass in stepFauna.
  (func (export "steerAndAdvance") (param $hCount i32) (param $spCount i32) (param $hasEco i32)
    (call $steer_herds (local.get $hCount) (local.get $spCount) (local.get $hasEco))
    (call $advance_herds (local.get $hCount) (local.get $spCount)))
)

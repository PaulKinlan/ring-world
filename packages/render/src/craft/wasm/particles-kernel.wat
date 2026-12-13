;; Zero-import WebAssembly kernel for packages/render/src/craft/particles.ts.
;; Advances smoothed CraftVisualState (f64 precision), computes atmospheric/skim/wash/
;; slipstream/orbital intensities, packs 8 x vec4 uniforms (32 f32s at offset 256),
;; and emits up to 64 screen-space trail/wash/ribbon instances (offset 512) strictly
;; inside <= 4,096 B so new WebAssembly.Module compiles synchronously everywhere.
;;
;; Memory layout (single 64 KiB page):
;;   0x0000 .. 0x007F : f64[16] CraftVisualState (in/out + 5 derived intensities)
;;   0x0100 .. 0x017F : f32[32] outUniforms (8 x vec4, base ptr = 256)
;;   0x0200 .. 0x09FF : f32[512] outInstances (up to 64 x 8 floats, base ptr = 512)
;;   0x0C00 .. 0x0E87 : batch[7] static 92-byte templates (stride 92 B, offset 3072)

(module
  (memory (export "memory") 1 1)

  ;; batch 0: fc_dust (land, ow <= 0.5)
  (data (i32.const 3072) "\0b\00\00\00\1d\00\00\00\00\00\00\00\00\00\80\3f\7b\14\2e\3f\8f\c2\75\3e\ec\51\38\3f\8f\c2\75\3d\ec\51\78\bf\8f\c2\f5\3c\29\5c\0f\3e\29\5c\0f\3d\ec\51\38\3e\0a\d7\23\3d\b6\f3\7d\3d\00\00\10\41\a6\9b\44\3c\42\60\65\3c\ae\47\61\3f\8f\c2\75\3e\1f\85\eb\3e\00\00\40\3f\00\00\80\3f")
  ;; batch 1: fc_rib
  (data (i32.const 3164) "\67\00\00\00\7f\00\00\00\01\00\00\00\cd\cc\ac\3f\00\00\40\3f\5c\8f\42\3f\ae\47\61\3e\00\00\00\00\f6\28\5c\bf\00\00\00\00\00\00\00\00\48\e1\ba\3f\00\00\00\00\ec\51\38\3d\cd\cc\4c\3d\7b\14\ae\3d\bc\74\93\3b\6f\12\83\3b\00\00\80\3f\00\00\00\00\8f\c2\f5\3e\52\b8\1e\3f\00\00\80\bf")
  ;; batch 2: sh_rib
  (data (i32.const 3256) "\29\00\00\00\3b\00\00\00\01\00\00\00\66\66\a6\3f\cd\cc\4c\3f\5c\8f\42\3f\ae\47\61\3e\00\00\00\00\7b\14\2e\bf\00\00\00\00\00\00\00\00\48\e1\ba\3f\00\00\00\00\ec\51\38\3d\cd\cc\4c\3d\7b\14\ae\3d\6c\09\79\3b\89\d2\5e\3b\00\00\80\3f\00\00\00\00\ae\47\e1\3e\e1\7a\14\3f\00\00\80\bf")
  ;; batch 3: sh_wash
  (data (i32.const 3348) "\97\00\00\00\ad\00\00\00\00\00\00\00\9a\99\59\3f\cd\cc\0c\3f\cd\cc\4c\3e\14\ae\47\3f\0a\d7\a3\3d\8f\c2\75\bf\0a\d7\23\3d\29\5c\0f\3e\8f\c2\f5\3c\cd\cc\4c\3e\6f\12\03\3d\ae\47\61\3d\00\00\10\41\42\60\65\3c\a6\9b\c4\3c\ae\47\61\3f\8f\c2\75\3e\ae\47\e1\3e\e1\7a\14\3f\00\00\80\3f")
  ;; batch 4: su_rib
  (data (i32.const 3440) "\49\00\00\00\59\00\00\00\01\00\00\00\33\33\73\3f\cd\cc\0c\3f\0a\d7\23\3f\00\00\00\00\0a\d7\a3\3e\8f\c2\75\bf\00\00\00\00\29\5c\0f\3e\00\00\00\00\00\00\00\00\6f\12\03\3d\0a\d7\23\3d\8f\c2\75\3d\58\39\b4\3b\0a\d7\a3\3b\00\00\80\3f\00\00\00\00\ec\51\b8\3e\66\66\e6\3e\00\00\80\bf")
  ;; batch 5: su_wash
  (data (i32.const 3532) "\bf\00\00\00\d3\00\00\00\00\00\00\00\cd\cc\4c\3f\00\00\00\3f\29\5c\8f\3e\c3\f5\28\3f\0a\d7\a3\3d\ec\51\78\bf\00\00\00\00\ae\47\e1\3d\00\00\00\00\00\00\00\00\42\60\e5\3c\0a\d7\23\3d\00\00\10\41\a6\9b\44\3c\bc\74\93\3c\00\00\80\3f\00\00\00\00\7b\14\ae\3e\66\66\e6\3e\00\00\80\3f")
  ;; batch 6: fc_dust (water, ow > 0.5)
  (data (i32.const 3624) "\0b\00\00\00\1d\00\00\00\00\00\00\00\00\00\80\3f\7b\14\2e\3f\8f\c2\75\3e\ec\51\38\3f\8f\c2\75\3d\ec\51\78\bf\8f\c2\f5\3c\29\5c\0f\3e\29\5c\0f\3d\ec\51\38\3e\0a\d7\23\3d\b6\f3\7d\3d\00\00\10\41\6f\12\03\3c\42\60\65\3c\8f\c2\75\3f\9a\99\99\3e\29\5c\0f\3f\00\00\40\3f\00\00\80\3f")

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.ne (local.get $x) (local.get $x))
      (then (local.get $lo))
      (else (f64.min (local.get $hi) (f64.max (local.get $lo) (local.get $x))))))

  (func $clamp32 (param $x f32) (param $lo f32) (param $hi f32) (result f32)
    (if (result f32) (f32.ne (local.get $x) (local.get $x))
      (then (local.get $lo))
      (else (f32.min (local.get $hi) (f32.max (local.get $lo) (local.get $x))))))

  (func $smoothstep32 (param $e0 f32) (param $e1 f32) (param $x f32) (result f32)
    (local $t f32)
    (local.set $t
      (call $clamp32
        (f32.div (f32.sub (local.get $x) (local.get $e0)) (f32.sub (local.get $e1) (local.get $e0)))
        (f32.const 0.0) (f32.const 1.0)))
    (f32.mul (f32.mul (local.get $t) (local.get $t)) (f32.sub (f32.const 3.0) (f32.mul (f32.const 2.0) (local.get $t)))))

  (func $exp_neg (param $x f64) (result f64)
    (local $kf f64)
    (local $k i32)
    (local $r f64)
    (local $p f64)
    (if (f64.ge (local.get $x) (f64.const 0.0)) (then (return (f64.const 1.0))))
    (if (f64.lt (local.get $x) (f64.const -40.0)) (then (return (f64.const 0.0))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.const 1.4426950408889634))))
    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 0.6931471803691238)))
        (f64.mul (local.get $kf) (f64.const 1.9082149292705877e-10))))
    (local.set $p
      (f64.add (f64.const 1.0)
        (f64.mul (local.get $r)
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $r)
              (f64.add (f64.const 0.5)
                (f64.mul (local.get $r)
                  (f64.add (f64.const 0.16666666666666666)
                    (f64.mul (local.get $r)
                      (f64.add (f64.const 0.041666666666666664)
                        (f64.mul (local.get $r)
                          (f64.add (f64.const 0.008333333333333333)
                            (f64.mul (local.get $r)
                              (f64.add (f64.const 0.001388888888888889)
                                (f64.mul (local.get $r)
                                  (f64.add (f64.const 0.0001984126984126984)
                                    (f64.mul (local.get $r)
                                      (f64.add (f64.const 0.0000248015873015873)
                                        (f64.mul (local.get $r) (f64.const 0.0000027557319223985893))))))))))))))))))))
    (f64.mul
      (local.get $p)
      (f64.reinterpret_i64
        (i64.shl (i64.add (i64.const 1023) (i64.extend_i32_s (local.get $k))) (i64.const 52)))))

  (func $ema_step (param $cur f64) (param $target f64) (param $dt f64) (param $tau f64) (result f64)
    (local $a f64)
    (local $next f64)
    (if (f64.le (local.get $dt) (f64.const 0.0)) (then (return (local.get $cur))))
    (local.set $a (f64.sub (f64.const 1.0) (call $exp_neg (f64.neg (f64.div (local.get $dt) (local.get $tau))))))
    (local.set $next (f64.add (local.get $cur) (f64.mul (f64.sub (local.get $target) (local.get $cur)) (local.get $a))))
    (if (result f64) (f64.lt (f64.abs (f64.sub (local.get $target) (local.get $next))) (f64.const 1e-5))
      (then (local.get $target))
      (else (local.get $next))))

  (func $sin_pi_life32 (param $life f32) (result f32)
    (local $u f32)
    (local $t f32)
    (local.set $u (f32.sub (local.get $life) (f32.const 0.5)))
    (local.set $t (f32.mul (local.get $u) (local.get $u)))
    (f32.sub (f32.const 1.0)
      (f32.mul (local.get $t)
        (f32.sub (f32.const 4.9348022)
          (f32.mul (local.get $t)
            (f32.sub (f32.const 4.0587121)
              (f32.mul (local.get $t)
                (f32.sub (f32.const 1.3352628)
                  (f32.mul (local.get $t)
                    (f32.sub (f32.const 0.23533063)
                      (f32.mul (local.get $t)
                        (f32.sub (f32.const 0.02580689)
                          (f32.mul (local.get $t) (f32.const 0.00192957))))))))))))))

  (func $slot_hash32 (param $i i32) (param $salt i32) (result f32)
    (local $n i32)
    (local.set $n
      (i32.xor
        (i32.mul (i32.add (local.get $i) (i32.const 1)) (i32.const 374761393))
        (i32.mul (i32.add (local.get $salt) (i32.const 1)) (i32.const 668265263))))
    (local.set $n (i32.mul (i32.xor (local.get $n) (i32.shr_u (local.get $n) (i32.const 13))) (i32.const 1274126177)))
    (local.set $n (i32.xor (local.get $n) (i32.shr_u (local.get $n) (i32.const 16))))
    (f32.div (f32.convert_i32_u (local.get $n)) (f32.const 4294967296.0)))

  (func $mod_pos (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $x) (f64.mul (f64.floor (f64.div (local.get $x) (local.get $m))) (local.get $m))))
    (if (f64.ge (local.get $r) (local.get $m)) (then (local.set $r (f64.sub (local.get $r) (local.get $m)))))
    (local.get $r))

  ;; Table-driven particle batch emitter reading static 92-byte template `batchIdx` (offset 3072 + 92*idx).
  (func $emit_batch
    (param $trailCount i32) (param $maxTrails i32) (param $count i32) (param $batchIdx i32)
    (param $phaseS f64) (param $safeAspect f32) (param $strength f32)
    (param $baseR f32) (param $baseG f32) (param $baseB f32) (param $aScaleMul f32)
    (result i32)

    (local $cfg i32) (local $i i32) (local $ptr i32)
    (local $salt1 i32) (local $salt2 i32) (local $useSeed i32)
    (local $aScale f32)
    (local $side f32) (local $seed f32) (local $lane f32)
    (local $life f32) (local $fade f32) (local $sparkle f32) (local $hw f32)

    (local.set $cfg (i32.add (i32.const 3072) (i32.mul (local.get $batchIdx) (i32.const 92))))
    (local.set $salt1 (i32.load offset=0 (local.get $cfg)))
    (local.set $salt2 (i32.load offset=4 (local.get $cfg)))
    (local.set $useSeed (i32.load offset=8 (local.get $cfg)))
    (local.set $aScale (f32.mul (f32.load offset=80 (local.get $cfg)) (local.get $aScaleMul)))

    (local.set $i (i32.sub (local.get $maxTrails) (local.get $trailCount)))
    (if (i32.gt_s (local.get $count) (local.get $i)) (then (local.set $count (local.get $i))))
    (local.set $i (i32.const 0))
    (loop $lp
      (if (i32.and (i32.lt_s (local.get $i) (local.get $count)) (i32.lt_s (local.get $trailCount) (local.get $maxTrails)))
        (then
          (local.set $side (if (result f32) (i32.eqz (i32.and (local.get $i) (i32.const 1))) (then (f32.const -1.0)) (else (f32.const 1.0))))
          (local.set $seed (call $slot_hash32 (local.get $i) (local.get $salt1)))
          (local.set $lane (call $slot_hash32 (local.get $i) (local.get $salt2)))
          (local.set $life
            (f32.demote_f64
              (call $mod_pos
                (f64.add
                  (f64.mul (local.get $phaseS)
                    (f64.promote_f32 (f32.add (f32.load offset=12 (local.get $cfg)) (f32.mul (local.get $seed) (f32.load offset=16 (local.get $cfg))))))
                  (f64.promote_f32 (local.get $seed)))
                (f64.const 1.0))))
          (local.set $fade (f32.mul (call $sin_pi_life32 (local.get $life)) (local.get $strength)))
          (if (f32.gt (local.get $fade) (f32.const 0.005))
            (then
              (local.set $ptr (i32.add (i32.const 512) (i32.shl (local.get $trailCount) (i32.const 5))))
              (local.set $hw
                (f32.min (f32.load offset=60 (local.get $cfg))
                  (f32.div (f32.add (f32.load offset=52 (local.get $cfg)) (f32.mul (local.get $life) (f32.load offset=56 (local.get $cfg)))) (local.get $safeAspect))))
              (local.set $sparkle (f32.add (f32.load offset=72 (local.get $cfg)) (f32.mul (f32.load offset=76 (local.get $cfg)) (local.get $lane))))
              (f32.store offset=0 (local.get $ptr)
                (f32.mul (local.get $side)
                  (f32.add (f32.load offset=20 (local.get $cfg))
                    (f32.add (f32.mul (local.get $life) (f32.load offset=24 (local.get $cfg)))
                      (f32.mul (local.get $lane) (f32.load offset=28 (local.get $cfg)))))))
              (f32.store offset=4 (local.get $ptr)
                (f32.add (f32.load offset=32 (local.get $cfg))
                  (f32.mul
                    (f32.add (f32.load offset=36 (local.get $cfg))
                      (f32.add (f32.mul (local.get $life) (f32.load offset=40 (local.get $cfg)))
                        (f32.mul (local.get $lane) (f32.load offset=44 (local.get $cfg)))))
                    (f32.sub (f32.const 1.0) (f32.mul (f32.load offset=48 (local.get $cfg)) (local.get $life))))))
              (f32.store offset=8 (local.get $ptr) (local.get $hw))
              (f32.store offset=12 (local.get $ptr)
                (f32.add (f32.load offset=64 (local.get $cfg))
                  (f32.mul
                    (if (result f32) (local.get $useSeed) (then (local.get $seed)) (else (local.get $life)))
                    (f32.load offset=68 (local.get $cfg)))))
              (f32.store offset=16 (local.get $ptr) (f32.mul (local.get $baseR) (local.get $sparkle)))
              (f32.store offset=20 (local.get $ptr) (f32.mul (local.get $baseG) (local.get $sparkle)))
              (f32.store offset=24 (local.get $ptr) (f32.mul (local.get $baseB) (local.get $sparkle)))
              (f32.store offset=28 (local.get $ptr)
                (f32.mul (f32.load offset=88 (local.get $cfg))
                  (call $clamp32 (f32.mul (local.get $fade) (local.get $aScale)) (f32.const 0.0) (f32.load offset=84 (local.get $cfg)))))
              (local.set $trailCount (i32.add (local.get $trailCount) (i32.const 1)))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp))))
    (local.get $trailCount))

  (func (export "stepCraftParticles")
    (param $tierId i32)
    (param $rawSpeed f64)
    (param $rawAir f64)
    (param $rawAlt f64)
    (param $rawEnergy f64)
    (param $rawRoll f64)
    (param $targetMounted f64)
    (param $targetBoost f64)
    (param $targetOverWater f64)
    (param $reducedMotion i32)
    (param $safeDt f64)
    (param $safeAspect f64)
    (param $isHero i32)
    (result i32)

    (local $z i32) (local $uptr i32)
    (local $initialized i32) (local $prevTierId i32) (local $tierChanged i32)
    (local $maxRoll f64)
    (local $mountedBlend f64) (local $boostRamp f64) (local $rollRad f64)
    (local $speedMps f64) (local $airDensity f64) (local $altAglM f64)
    (local $overWaterBlend f64) (local $energy f64) (local $phaseS f64)
    (local $effectiveAir f32) (local $spd32 f32) (local $alt32 f32) (local $boost32 f32) (local $ow32 f32) (local $aspect32 f32)
    (local $machGlow f32) (local $skimIntensity f32) (local $groundWash f32) (local $slipstream f32) (local $orbitalWake f32)
    (local $phaseRate f64) (local $maxTrails i32) (local $trailCount i32) (local $count i32)
    (local $skimR f32) (local $skimG f32) (local $skimB f32)
    (local $washR f32) (local $washG f32) (local $washB f32) (local $washAlphaScale f32)
    (local $accentR f32) (local $accentG f32) (local $accentB f32)
    (local $dustStrength f32) (local $pulseMix f32) (local $frameVerts i32)

    (local.set $z (i32.const 0))
    (local.set $maxRoll (if (result f64) (local.get $reducedMotion) (then (f64.const 0.035)) (else (f64.const 0.35))))
    (local.set $rawRoll (call $clamp (local.get $rawRoll) (f64.neg (local.get $maxRoll)) (local.get $maxRoll)))

    (local.set $prevTierId (i32.trunc_f64_s (f64.load offset=0 (local.get $z))))
    (local.set $initialized (i32.trunc_f64_s (f64.load offset=8 (local.get $z))))

    (if (i32.eqz (local.get $initialized))
      (then
        (local.set $mountedBlend (local.get $targetMounted))
        (local.set $boostRamp
          (if (result f64) (f64.gt (local.get $targetBoost) (f64.const 0.0))
            (then (call $ema_step (f64.const 0.0) (f64.const 1.0) (local.get $safeDt) (f64.const 0.28)))
            (else (f64.const 0.0))))
        (local.set $rollRad (local.get $rawRoll))
        (local.set $speedMps (local.get $rawSpeed))
        (local.set $airDensity (local.get $rawAir))
        (local.set $altAglM (local.get $rawAlt))
        (local.set $overWaterBlend (local.get $targetOverWater))
        (local.set $energy (local.get $rawEnergy)))
      (else
        (local.set $tierChanged (i32.ne (local.get $prevTierId) (local.get $tierId)))
        (local.set $mountedBlend (call $ema_step (f64.load offset=16 (local.get $z)) (local.get $targetMounted) (local.get $safeDt) (f64.const 0.14)))
        (local.set $boostRamp (call $ema_step (f64.load offset=24 (local.get $z)) (local.get $targetBoost) (local.get $safeDt) (f64.const 0.28)))
        (local.set $rollRad
          (call $clamp (call $ema_step (f64.load offset=32 (local.get $z)) (local.get $rawRoll) (local.get $safeDt) (f64.const 0.12)) (f64.neg (local.get $maxRoll)) (local.get $maxRoll)))
        (local.set $speedMps (if (result f64) (local.get $tierChanged) (then (local.get $rawSpeed)) (else (call $ema_step (f64.load offset=40 (local.get $z)) (local.get $rawSpeed) (local.get $safeDt) (f64.const 0.1)))))
        (local.set $airDensity (if (result f64) (local.get $tierChanged) (then (local.get $rawAir)) (else (call $ema_step (f64.load offset=48 (local.get $z)) (local.get $rawAir) (local.get $safeDt) (f64.const 0.15)))))
        (local.set $altAglM (if (result f64) (local.get $tierChanged) (then (local.get $rawAlt)) (else (call $ema_step (f64.load offset=56 (local.get $z)) (local.get $rawAlt) (local.get $safeDt) (f64.const 0.1)))))
        (local.set $overWaterBlend (if (result f64) (local.get $tierChanged) (then (local.get $targetOverWater)) (else (call $ema_step (f64.load offset=64 (local.get $z)) (local.get $targetOverWater) (local.get $safeDt) (f64.const 0.18)))))
        (local.set $energy (call $ema_step (f64.load offset=72 (local.get $z)) (local.get $rawEnergy) (local.get $safeDt) (f64.const 0.08)))))

    (if (i32.and (f64.le (local.get $rawAir) (f64.const 1e-6)) (f64.lt (local.get $airDensity) (f64.const 1e-4)))
      (then (local.set $airDensity (f64.const 0.0))))
    (local.set $effectiveAir (f32.demote_f64 (local.get $airDensity)))
    (local.set $spd32 (f32.demote_f64 (local.get $speedMps)))
    (local.set $alt32 (f32.demote_f64 (local.get $altAglM)))
    (local.set $boost32 (f32.demote_f64 (local.get $boostRamp)))
    (local.set $ow32 (f32.demote_f64 (local.get $overWaterBlend)))
    (local.set $aspect32 (f32.demote_f64 (local.get $safeAspect)))

    (local.set $machGlow (f32.const 0.0))
    (local.set $skimIntensity (f32.const 0.0))
    (local.set $groundWash (f32.const 0.0))
    (local.set $slipstream (f32.const 0.0))
    (local.set $orbitalWake (f32.const 0.0))
    (local.set $accentR (f32.const 1.0))
    (local.set $accentG (f32.const 0.72))
    (local.set $accentB (f32.const 0.32))

    ;; Unified tier branch for intensities & accent colors
    (if (i32.eq (local.get $tierId) (i32.const 2))
      (then
        (local.set $skimIntensity
          (f32.mul
            (f32.sub (f32.const 1.0) (call $smoothstep32 (f32.const 1.5) (f32.const 6.0) (local.get $alt32)))
            (call $smoothstep32 (f32.const 6.0) (f32.const 35.0) (local.get $spd32))))
        (if (f32.gt (local.get $effectiveAir) (f32.const 0.0))
          (then
            (local.set $groundWash
              (f32.mul
                (f32.mul (local.get $effectiveAir) (f32.sub (f32.const 1.0) (call $smoothstep32 (f32.const 1.5) (f32.const 12.0) (local.get $alt32))))
                (f32.max (call $smoothstep32 (f32.const 6.0) (f32.const 35.0) (local.get $spd32)) (f32.mul (local.get $boost32) (f32.const 0.9)))))))
        (local.set $slipstream
          (call $clamp32
            (f32.add
              (f32.mul (local.get $boost32) (f32.add (f32.const 0.45) (f32.mul (f32.const 0.55) (local.get $effectiveAir))))
              (f32.mul (f32.mul (call $smoothstep32 (f32.const 52.0) (f32.const 110.0) (local.get $spd32)) (local.get $effectiveAir)) (f32.const 0.65)))
            (f32.const 0.0) (f32.const 1.0)))
        (local.set $accentR (f32.const 0.32))
        (local.set $accentG (f32.const 0.88))
        (local.set $accentB (f32.const 0.96)))
      (else
        (if (i32.eq (local.get $tierId) (i32.const 3))
          (then
            (if (f32.gt (local.get $effectiveAir) (f32.const 0.0))
              (then
                (local.set $machGlow (f32.mul (local.get $effectiveAir) (call $smoothstep32 (f32.const 250.0) (f32.const 900.0) (local.get $spd32))))
                (local.set $groundWash
                  (f32.mul
                    (f32.mul (local.get $effectiveAir) (f32.sub (f32.const 1.0) (call $smoothstep32 (f32.const 3.0) (f32.const 45.0) (local.get $alt32))))
                    (f32.max (call $smoothstep32 (f32.const 12.0) (f32.const 85.0) (local.get $spd32)) (local.get $boost32))))))
            (local.set $slipstream
              (call $clamp32
                (f32.add
                  (f32.mul (local.get $boost32) (f32.add (f32.const 0.55) (f32.mul (f32.const 0.45) (local.get $effectiveAir))))
                  (f32.mul (f32.mul (call $smoothstep32 (f32.const 220.0) (f32.const 780.0) (local.get $spd32)) (local.get $effectiveAir)) (f32.const 0.7)))
                (f32.const 0.0) (f32.const 1.0)))
            (local.set $orbitalWake
              (call $clamp32
                (f32.max
                  (f32.mul (call $smoothstep32 (f32.const 6000.0) (f32.const 35000.0) (local.get $alt32)) (call $smoothstep32 (f32.const 260.0) (f32.const 950.0) (local.get $spd32)))
                  (f32.mul (f32.mul (f32.sub (f32.const 1.0) (f32.mul (local.get $effectiveAir) (f32.const 0.65))) (local.get $boost32)) (call $smoothstep32 (f32.const 120.0) (f32.const 500.0) (local.get $spd32))))
                (f32.const 0.0) (f32.const 1.0)))
            (local.set $accentR (f32.add (f32.const 0.52) (f32.mul (f32.const 0.88) (local.get $machGlow))))
            (local.set $accentG (f32.sub (f32.const 0.82) (f32.mul (f32.const 0.18) (local.get $machGlow))))
            (local.set $accentB (f32.sub (f32.const 1.25) (f32.mul (f32.const 0.85) (local.get $machGlow)))))
          (else
            (if (i32.eq (local.get $tierId) (i32.const 1))
              (then
                (if (f32.gt (local.get $effectiveAir) (f32.const 0.0))
                  (then
                    (local.set $groundWash
                      (f32.mul
                        (f32.mul (local.get $effectiveAir) (f32.sub (f32.const 1.0) (call $smoothstep32 (f32.const 0.5) (f32.const 8.0) (local.get $alt32))))
                        (local.get $boost32)))))
                (local.set $slipstream
                  (call $clamp32
                    (f32.mul (local.get $boost32) (f32.add (f32.const 0.4) (f32.mul (f32.const 0.6) (local.get $effectiveAir))))
                    (f32.const 0.0) (f32.const 1.0)))))))))

    (local.set $phaseRate
      (if (result f64) (local.get $reducedMotion)
        (then (f64.const 0.25))
        (else (f64.add (f64.const 1.0) (f64.min (f64.const 2.5) (f64.mul (local.get $speedMps) (f64.const 0.008)))))))
    (local.set $phaseS
      (call $mod_pos (f64.add (f64.load offset=80 (local.get $z)) (f64.mul (local.get $safeDt) (local.get $phaseRate))) (f64.const 4096.0)))

    (f64.store offset=0 (local.get $z) (f64.convert_i32_s (local.get $tierId)))
    (f64.store offset=8 (local.get $z) (f64.const 1.0))
    (f64.store offset=16 (local.get $z) (local.get $mountedBlend))
    (f64.store offset=24 (local.get $z) (local.get $boostRamp))
    (f64.store offset=32 (local.get $z) (local.get $rollRad))
    (f64.store offset=40 (local.get $z) (local.get $speedMps))
    (f64.store offset=48 (local.get $z) (local.get $airDensity))
    (f64.store offset=56 (local.get $z) (local.get $altAglM))
    (f64.store offset=64 (local.get $z) (local.get $overWaterBlend))
    (f64.store offset=72 (local.get $z) (local.get $energy))
    (f64.store offset=80 (local.get $z) (local.get $phaseS))
    (f64.store offset=88 (local.get $z) (f64.promote_f32 (local.get $machGlow)))
    (f64.store offset=96 (local.get $z) (f64.promote_f32 (local.get $skimIntensity)))
    (f64.store offset=104 (local.get $z) (f64.promote_f32 (local.get $groundWash)))
    (f64.store offset=112 (local.get $z) (f64.promote_f32 (local.get $slipstream)))
    (f64.store offset=120 (local.get $z) (f64.promote_f32 (local.get $orbitalWake)))

    (if
      (i32.and
        (i32.and (f64.le (local.get $targetMounted) (f64.const 0.0)) (f64.le (local.get $mountedBlend) (f64.const 1e-3)))
        (i32.and (f64.le (local.get $targetBoost) (f64.const 0.0)) (f64.le (local.get $boostRamp) (f64.const 1e-3))))
      (then (return (i32.const -1))))

    (local.set $maxTrails (if (result i32) (local.get $isHero) (then (i32.const 64)) (else (i32.const 32))))
    (local.set $trailCount (i32.const 0))

    (local.set $skimR (f32.add (f32.const 0.76) (f32.mul (f32.const -0.14) (local.get $ow32))))
    (local.set $skimG (f32.add (f32.const 0.58) (f32.mul (f32.const 0.32) (local.get $ow32))))
    (local.set $skimB (f32.add (f32.const 0.36) (f32.mul (f32.const 0.62) (local.get $ow32))))
    (local.set $washR (f32.add (f32.const 0.8) (f32.mul (f32.const -0.18) (local.get $ow32))))
    (local.set $washG (f32.add (f32.const 0.62) (f32.mul (f32.const 0.28) (local.get $ow32))))
    (local.set $washB (f32.add (f32.const 0.4) (f32.mul (f32.const 0.58) (local.get $ow32))))
    (local.set $washAlphaScale (if (result f32) (local.get $reducedMotion) (then (f32.const 0.35)) (else (f32.const 1.0))))

    (if (i32.eq (local.get $tierId) (i32.const 2))
      (then
        (local.set $dustStrength (f32.max (local.get $skimIntensity) (local.get $groundWash)))
        (if (f32.gt (local.get $dustStrength) (f32.const 0.01))
          (then
            (local.set $count (if (result i32) (local.get $isHero) (then (i32.const 36)) (else (i32.const 18))))
            (if (i32.and (local.get $reducedMotion) (i32.gt_s (local.get $count) (i32.const 12)))
              (then (local.set $count (i32.const 12))))
            (local.set $trailCount
              (call $emit_batch
                (local.get $trailCount) (local.get $maxTrails) (local.get $count)
                (if (result i32) (f32.gt (local.get $ow32) (f32.const 0.5)) (then (i32.const 6)) (else (i32.const 0)))
                (local.get $phaseS) (local.get $aspect32) (local.get $dustStrength)
                (local.get $skimR) (local.get $skimG) (local.get $skimB) (local.get $washAlphaScale)))))
        (if (i32.and (f32.gt (local.get $slipstream) (f32.const 0.01)) (i32.eqz (local.get $reducedMotion)))
          (then
            (local.set $trailCount
              (call $emit_batch
                (local.get $trailCount) (local.get $maxTrails)
                (if (result i32) (local.get $isHero) (then (i32.const 24)) (else (i32.const 12)))
                (i32.const 1)
                (local.get $phaseS) (local.get $aspect32) (local.get $slipstream)
                (f32.mul (local.get $accentR) (f32.const 1.3))
                (f32.mul (local.get $accentG) (f32.const 1.3))
                (f32.mul (local.get $accentB) (f32.const 1.35)) (f32.const 1.0))))))
      (else
        (if (i32.and (i32.eq (local.get $tierId) (i32.const 3)) (i32.eqz (local.get $reducedMotion)))
          (then
            (if (f32.gt (local.get $slipstream) (f32.const 0.01))
              (then
                (local.set $pulseMix (f32.sub (f32.const 1.0) (local.get $effectiveAir)))
                (local.set $trailCount
                  (call $emit_batch
                    (local.get $trailCount) (local.get $maxTrails)
                    (if (result i32) (local.get $isHero) (then (i32.const 36)) (else (i32.const 18)))
                    (i32.const 2)
                    (local.get $phaseS) (local.get $aspect32) (local.get $slipstream)
                    (f32.add (f32.mul (local.get $accentR) (f32.sub (f32.const 1.38) (f32.mul (f32.const 0.16) (local.get $pulseMix)))) (f32.mul (f32.const 0.24) (local.get $pulseMix)))
                    (f32.add (f32.mul (local.get $accentG) (f32.const 1.34)) (f32.mul (f32.const 0.2) (local.get $pulseMix)))
                    (f32.mul (local.get $accentB) (f32.add (f32.const 1.42) (f32.mul (f32.const 0.3) (local.get $pulseMix))))
                    (f32.add (f32.const 1.0) (f32.mul (f32.div (f32.const 0.12) (f32.const 0.44)) (local.get $pulseMix)))))))
            (if (f32.gt (local.get $groundWash) (f32.const 0.01))
              (then
                (local.set $trailCount
                  (call $emit_batch
                    (local.get $trailCount) (local.get $maxTrails)
                    (if (result i32) (local.get $isHero) (then (i32.const 24)) (else (i32.const 12)))
                    (i32.const 3)
                    (local.get $phaseS) (local.get $aspect32) (local.get $groundWash)
                    (local.get $washR) (local.get $washG) (local.get $washB) (f32.const 1.0))))))
          (else
            (if
              (i32.and
                (i32.eq (local.get $tierId) (i32.const 1))
                (i32.and (f32.gt (local.get $boost32) (f32.const 0.01)) (i32.eqz (local.get $reducedMotion))))
              (then
                (local.set $trailCount
                  (call $emit_batch
                    (local.get $trailCount) (local.get $maxTrails)
                    (if (result i32) (local.get $isHero) (then (i32.const 18)) (else (i32.const 10)))
                    (i32.const 4)
                    (local.get $phaseS) (local.get $aspect32) (local.get $boost32)
                    (f32.mul (local.get $accentR) (f32.const 1.3))
                    (f32.mul (local.get $accentG) (f32.const 1.15))
                    (f32.mul (local.get $accentB) (f32.const 0.95)) (f32.const 1.0)))
                (if (f32.gt (local.get $groundWash) (f32.const 0.01))
                  (then
                    (local.set $trailCount
                      (call $emit_batch
                        (local.get $trailCount) (local.get $maxTrails)
                        (if (result i32) (local.get $isHero) (then (i32.const 12)) (else (i32.const 6)))
                        (i32.const 5)
                        (local.get $phaseS) (local.get $aspect32) (local.get $groundWash)
                        (local.get $washR) (local.get $washG) (local.get $washB) (f32.const 1.0)))))))))))

    (local.set $frameVerts (if (result i32) (i32.eq (local.get $tierId) (i32.const 3)) (then (i32.const 24)) (else (i32.const 6))))
    (local.set $uptr (i32.const 256))

    (f32.store offset=0 (local.get $uptr) (f32.convert_i32_s (local.get $tierId)))
    (f32.store offset=4 (local.get $uptr) (f32.demote_f64 (local.get $mountedBlend)))
    (f32.store offset=8 (local.get $uptr) (local.get $boost32))
    (f32.store offset=12 (local.get $uptr) (f32.demote_f64 (local.get $rollRad)))
    (f32.store offset=16 (local.get $uptr) (call $clamp32 (f32.div (local.get $spd32) (f32.const 900.0)) (f32.const 0.0) (f32.const 1.5)))
    (f32.store offset=20 (local.get $uptr) (local.get $effectiveAir))
    (f32.store offset=24 (local.get $uptr) (local.get $machGlow))
    (f32.store offset=28 (local.get $uptr) (local.get $skimIntensity))
    (f32.store offset=32 (local.get $uptr) (local.get $ow32))
    (f32.store offset=36 (local.get $uptr) (f32.demote_f64 (local.get $energy)))
    (f32.store offset=40 (local.get $uptr) (f32.convert_i32_s (local.get $reducedMotion)))
    (f32.store offset=44 (local.get $uptr) (f32.demote_f64 (local.get $phaseS)))
    (f32.store offset=48 (local.get $uptr) (local.get $aspect32))
    (f32.store offset=52 (local.get $uptr) (f32.convert_i32_s (local.get $isHero)))
    (f32.store offset=56 (local.get $uptr) (f32.convert_i32_s (local.get $trailCount)))
    (f32.store offset=60 (local.get $uptr) (f32.const 0.14))
    (f32.store offset=64 (local.get $uptr) (local.get $skimR))
    (f32.store offset=68 (local.get $uptr) (local.get $skimG))
    (f32.store offset=72 (local.get $uptr) (local.get $skimB))
    (f32.store offset=76 (local.get $uptr) (local.get $skimIntensity))
    (f32.store offset=80 (local.get $uptr) (local.get $accentR))
    (f32.store offset=84 (local.get $uptr) (local.get $accentG))
    (f32.store offset=88 (local.get $uptr) (local.get $accentB))
    (f32.store offset=92 (local.get $uptr) (local.get $boost32))
    (f32.store offset=96 (local.get $uptr) (local.get $groundWash))
    (f32.store offset=100 (local.get $uptr) (local.get $slipstream))
    (f32.store offset=104 (local.get $uptr) (local.get $orbitalWake))
    (f32.store offset=108 (local.get $uptr) (call $clamp32 (f32.div (local.get $alt32) (f32.const 50.0)) (f32.const 0.0) (f32.const 1.0)))
    (f32.store offset=112 (local.get $uptr) (local.get $washR))
    (f32.store offset=116 (local.get $uptr) (local.get $washG))
    (f32.store offset=120 (local.get $uptr) (local.get $washB))
    (f32.store offset=124 (local.get $uptr) (local.get $washAlphaScale))

    (i32.or (i32.shl (local.get $frameVerts) (i32.const 8)) (local.get $trailCount)))
)

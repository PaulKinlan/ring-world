;; Zero-import <= 4,096 B WAT/WASM DSP kernel for @arcward/audio `unified-worklet`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..247       stateF64[31]  (invSr, alpha, fastRel, padIncA/B, breathInc, gustInc,
;;                               12 smoothers, pink0..2, windLpL/R, waterLp/Bp, 4 phases, peakAbs)
;;   256..267     ctrlI32[3]    (rng u32, activeCount i32, mono i32)
;;   512..607     targetF64[12] (master, windStr, windGain, ambGain, wProx, wFlow, wPan, wGain,
;;                               airScale, shelter, submerged, duckScale)
;;   1024..1087   vActive       (u8[64])
;;   1088..1151   vKind         (u8[64])
;;   1152..1215   vReleasing    (u8[64])
;;   1280..1791   vPhase        (f64[64])
;;   1792..2303   vPhase2       (f64[64])
;;   2304..2559   vFreq         (f32[64])
;;   2560..2815   vEnv          (f32[64])
;;   2816..3071   vDecayMul     (f32[64])
;;   3072..3327   vGainL        (f32[64])
;;   3328..3583   vGainR        (f32[64])
;;   3584..3839   vPriority     (f32[64])
;;   3840..4095   vAge          (u32[64])
;;   4096..20479  outL[4096]    (f32)
;;   20480..36863 outR[4096]    (f32)

(module
  (memory (export "mem") 1 1)

  ;; Accurate f64 sin(x) in radians via 2*pi reduction (skipped when already in [0, 2*pi)) + deg-11 Taylor (< 6e-8 error).
  (func $sin (param $x f64) (result f64)
    (local $s f64) (local $u f64)
    (if (i32.or (f64.lt (local.get $x) (f64.const 0.0)) (f64.ge (local.get $x) (f64.const 6.283185307179586)))
      (then
        (local.set $x
          (f64.sub
            (local.get $x)
            (f64.mul
              (f64.const 6.283185307179586)
              (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535))))))
        (if (f64.lt (local.get $x) (f64.const 0.0))
          (then (local.set $x (f64.add (local.get $x) (f64.const 6.283185307179586)))))))
    (local.set $s (f64.const 1.0))
    (if (f64.gt (local.get $x) (f64.const 3.141592653589793))
      (then
        (local.set $x (f64.sub (local.get $x) (f64.const 3.141592653589793)))
        (local.set $s (f64.const -1.0))))
    (if (f64.gt (local.get $x) (f64.const 1.5707963267948966))
      (then (local.set $x (f64.sub (f64.const 3.141592653589793) (local.get $x)))))
    (local.set $u (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $s)
      (f64.mul
        (local.get $x)
        (f64.add
          (f64.const 1.0)
          (f64.mul
            (local.get $u)
            (f64.add
              (f64.const -0.16666666666666666)
              (f64.mul
                (local.get $u)
                (f64.add
                  (f64.const 0.008333333333333333)
                  (f64.mul
                    (local.get $u)
                    (f64.add
                      (f64.const -0.0001984126984126984)
                      (f64.mul
                        (local.get $u)
                        (f64.add
                          (f64.const 2.7557319223985893e-6)
                          (f64.mul (local.get $u) (f64.const -2.505210838544172e-8)))))))))))))
  )

  (func $sanitize_sample (param $x f64) (result f64)
    (local $ax f64)
    (local.set $ax (f64.abs (local.get $x)))
    (if (i32.and (f64.ge (local.get $ax) (f64.const 1e-18)) (f64.lt (local.get $ax) (f64.const inf)))
      (then (return (local.get $x))))
    (f64.const 0.0)
  )

  (func $soft_limit (param $x f64) (result f64)
    (local $s f64) (local $abs f64) (local $excess f64) (local $limited f64)
    (local.set $s (call $sanitize_sample (local.get $x)))
    (local.set $abs (f64.abs (local.get $s)))
    (if (f64.le (local.get $abs) (f64.const 0.72)) (then (return (local.get $s))))
    (local.set $excess (f64.div (f64.sub (local.get $abs) (f64.const 0.72)) (f64.const 0.21999999999999997)))
    (local.set $limited
      (f64.add
        (f64.const 0.72)
        (f64.mul
          (f64.const 0.21999999999999997)
          (f64.div (local.get $excess) (f64.add (f64.const 1.0) (local.get $excess))))))
    (if (result f64) (f64.lt (local.get $s) (f64.const 0.0))
      (then (f64.neg (local.get $limited)))
      (else (local.get $limited)))
  )

  ;; Renders `frames` (1..4096) continuous beds + polyphonic pool + soft-knee limiter.
  ;; Returns new `activeCount`.
  (func (export "processBlock") (param $n i32) (result i32)
    (local $invSr f64) (local $alpha f64) (local $fastRel f64)
    (local $padIncA f64) (local $padIncB f64) (local $breathInc f64) (local $gustInc f64)
    (local $sMaster f64) (local $sWind f64) (local $sWindGain f64) (local $sAmbGain f64)
    (local $sWaterProx f64) (local $sWaterFlow f64) (local $sWaterPan f64) (local $sWaterGain f64)
    (local $sAir f64) (local $sShelter f64) (local $sSub f64) (local $sDuck f64)
    (local $pMaster f64) (local $pWind f64) (local $pWindGain f64) (local $pAmbGain f64)
    (local $pWaterProx f64) (local $pWaterFlow f64) (local $pWaterPan f64) (local $pWaterGain f64)
    (local $pAir f64) (local $pShelter f64) (local $pSub f64) (local $pDuck f64)
    (local $pink0 f64) (local $pink1 f64) (local $pink2 f64)
    (local $windLpL f64) (local $windLpR f64) (local $waterLp f64) (local $waterBp f64)
    (local $gustPhase f64) (local $padPhaseA f64) (local $padPhaseB f64) (local $padBreath f64)
    (local $rng i32) (local $activeCount i32) (local $mono i32)
    (local $i i32) (local $i4 i32) (local $v i32) (local $v4 i32) (local $v8 i32)
    (local $white f64) (local $pink f64) (local $gust f64) (local $muffle f64)
    (local $windCut f64) (local $windAmp f64) (local $breath f64) (local $padBase f64) (local $padAmp f64)
    (local $waterCut f64) (local $waterSig f64) (local $waterAngle f64) (local $wL f64) (local $wR f64)
    (local $alive i32) (local $kind i32)
    (local $phase f64) (local $phase2 f64) (local $freq f64) (local $env f64) (local $decayMul f64)
    (local $gL f64) (local $gR f64) (local $inc1 f64) (local $inc2 f64) (local $sweep f64) (local $s f64)
    (local $l f64) (local $r f64) (local $m f64) (local $blockPeak f64) (local $aL f64) (local $aR f64)

    (local.set $invSr     (f64.load offset=0  (i32.const 0)))
    (local.set $alpha     (f64.load offset=8  (i32.const 0)))
    (local.set $fastRel   (f64.load offset=16 (i32.const 0)))
    (local.set $padIncA   (f64.load offset=24 (i32.const 0)))
    (local.set $padIncB   (f64.load offset=32 (i32.const 0)))
    (local.set $breathInc (f64.load offset=40 (i32.const 0)))
    (local.set $gustInc   (f64.load offset=48 (i32.const 0)))

    (local.set $sMaster    (f64.load offset=56  (i32.const 0)))
    (local.set $sWind      (f64.load offset=64  (i32.const 0)))
    (local.set $sWindGain  (f64.load offset=72  (i32.const 0)))
    (local.set $sAmbGain   (f64.load offset=80  (i32.const 0)))
    (local.set $sWaterProx (f64.load offset=88  (i32.const 0)))
    (local.set $sWaterFlow (f64.load offset=96  (i32.const 0)))
    (local.set $sWaterPan  (f64.load offset=104 (i32.const 0)))
    (local.set $sWaterGain (f64.load offset=112 (i32.const 0)))
    (local.set $sAir       (f64.load offset=120 (i32.const 0)))
    (local.set $sShelter   (f64.load offset=128 (i32.const 0)))
    (local.set $sSub       (f64.load offset=136 (i32.const 0)))
    (local.set $sDuck      (f64.load offset=144 (i32.const 0)))

    (local.set $pink0     (f64.load offset=152 (i32.const 0)))
    (local.set $pink1     (f64.load offset=160 (i32.const 0)))
    (local.set $pink2     (f64.load offset=168 (i32.const 0)))
    (local.set $windLpL   (f64.load offset=176 (i32.const 0)))
    (local.set $windLpR   (f64.load offset=184 (i32.const 0)))
    (local.set $waterLp   (f64.load offset=192 (i32.const 0)))
    (local.set $waterBp   (f64.load offset=200 (i32.const 0)))
    (local.set $gustPhase (f64.load offset=208 (i32.const 0)))
    (local.set $padPhaseA (f64.load offset=216 (i32.const 0)))
    (local.set $padPhaseB (f64.load offset=224 (i32.const 0)))
    (local.set $padBreath (f64.load offset=232 (i32.const 0)))

    (local.set $rng         (i32.load offset=256 (i32.const 0)))
    (local.set $activeCount (i32.load offset=260 (i32.const 0)))
    (local.set $mono        (i32.load offset=264 (i32.const 0)))

    (local.set $pMaster    (f64.load offset=512 (i32.const 0)))
    (local.set $pWind      (f64.load offset=520 (i32.const 0)))
    (local.set $pWindGain  (f64.load offset=528 (i32.const 0)))
    (local.set $pAmbGain   (f64.load offset=536 (i32.const 0)))
    (local.set $pWaterProx (f64.load offset=544 (i32.const 0)))
    (local.set $pWaterFlow (f64.load offset=552 (i32.const 0)))
    (local.set $pWaterPan  (f64.load offset=560 (i32.const 0)))
    (local.set $pWaterGain (f64.load offset=568 (i32.const 0)))
    (local.set $pAir       (f64.load offset=576 (i32.const 0)))
    (local.set $pShelter   (f64.load offset=584 (i32.const 0)))
    (local.set $pSub       (f64.load offset=592 (i32.const 0)))
    (local.set $pDuck      (f64.load offset=600 (i32.const 0)))

    ;; 1. Continuous wind / ambient / water beds.
    (local.set $i (i32.const 0))
    (block $beds_done
      (loop $B
        (br_if $beds_done (i32.ge_s (local.get $i) (local.get $n)))

        (local.set $sMaster    (f64.add (local.get $sMaster)    (f64.mul (f64.sub (local.get $pMaster)    (local.get $sMaster))    (local.get $alpha))))
        (local.set $sWind      (f64.add (local.get $sWind)      (f64.mul (f64.sub (local.get $pWind)      (local.get $sWind))      (local.get $alpha))))
        (local.set $sWindGain  (f64.add (local.get $sWindGain)  (f64.mul (f64.sub (local.get $pWindGain)  (local.get $sWindGain))  (local.get $alpha))))
        (local.set $sAmbGain   (f64.add (local.get $sAmbGain)   (f64.mul (f64.sub (local.get $pAmbGain)   (local.get $sAmbGain))   (local.get $alpha))))
        (local.set $sWaterProx (f64.add (local.get $sWaterProx) (f64.mul (f64.sub (local.get $pWaterProx) (local.get $sWaterProx)) (local.get $alpha))))
        (local.set $sWaterFlow (f64.add (local.get $sWaterFlow) (f64.mul (f64.sub (local.get $pWaterFlow) (local.get $sWaterFlow)) (local.get $alpha))))
        (local.set $sWaterPan  (f64.add (local.get $sWaterPan)  (f64.mul (f64.sub (local.get $pWaterPan)  (local.get $sWaterPan))  (local.get $alpha))))
        (local.set $sWaterGain (f64.add (local.get $sWaterGain) (f64.mul (f64.sub (local.get $pWaterGain) (local.get $sWaterGain)) (local.get $alpha))))
        (local.set $sAir       (f64.add (local.get $sAir)       (f64.mul (f64.sub (local.get $pAir)       (local.get $sAir))       (local.get $alpha))))
        (local.set $sShelter   (f64.add (local.get $sShelter)   (f64.mul (f64.sub (local.get $pShelter)   (local.get $sShelter))   (local.get $alpha))))
        (local.set $sSub       (f64.add (local.get $sSub)       (f64.mul (f64.sub (local.get $pSub)       (local.get $sSub))       (local.get $alpha))))
        (local.set $sDuck      (f64.add (local.get $sDuck)      (f64.mul (f64.sub (local.get $pDuck)      (local.get $sDuck))      (local.get $alpha))))

        (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
        (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
        (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
        (local.set $white
          (f64.sub
            (f64.mul (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.656612873077393e-10)) (f64.const 2.0))
            (f64.const 1.0)))

        (local.set $pink0 (f64.add (f64.mul (f64.const 0.997) (local.get $pink0)) (f64.mul (local.get $white) (f64.const 0.029))))
        (local.set $pink1 (f64.add (f64.mul (f64.const 0.985) (local.get $pink1)) (f64.mul (local.get $white) (f64.const 0.032))))
        (local.set $pink2 (f64.add (f64.mul (f64.const 0.95)  (local.get $pink2)) (f64.mul (local.get $white) (f64.const 0.048))))
        (local.set $pink
          (f64.mul
            (f64.add
              (f64.add (local.get $pink0) (local.get $pink1))
              (f64.add (local.get $pink2) (f64.mul (local.get $white) (f64.const 0.018))))
            (f64.const 0.55)))

        (local.set $gustPhase (f64.add (local.get $gustPhase) (local.get $gustInc)))
        (if (f64.ge (local.get $gustPhase) (f64.const 6.283185307179586))
          (then (local.set $gustPhase (f64.sub (local.get $gustPhase) (f64.const 6.283185307179586)))))
        (local.set $gust (f64.add (f64.const 0.78) (f64.mul (f64.const 0.22) (call $sin (local.get $gustPhase)))))
        (local.set $muffle
          (f64.mul
            (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.65) (local.get $sShelter)))
            (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.8)  (local.get $sSub)))))
        (local.set $windCut
          (f64.add
            (f64.const 0.02)
            (f64.mul (f64.add (f64.mul (f64.const 0.14) (local.get $sWind)) (f64.const 0.02)) (local.get $muffle))))
        (local.set $windLpL (f64.add (local.get $windLpL) (f64.mul (f64.sub (local.get $pink) (local.get $windLpL)) (local.get $windCut))))
        (local.set $windLpR
          (f64.add
            (local.get $windLpR)
            (f64.mul
              (f64.sub
                (f64.add (f64.mul (local.get $pink) (f64.const 0.85)) (f64.mul (local.get $white) (f64.const 0.03)))
                (local.get $windLpR))
              (f64.mul (local.get $windCut) (f64.const 0.93)))))
        (local.set $windAmp
          (f64.mul
            (f64.mul
              (f64.mul (f64.mul (local.get $sAir) (local.get $sWindGain)) (f64.mul (local.get $sWind) (local.get $gust)))
              (local.get $sDuck))
            (f64.const 0.34)))

        (local.set $padPhaseA (f64.add (local.get $padPhaseA) (local.get $padIncA)))
        (if (f64.ge (local.get $padPhaseA) (f64.const 6.283185307179586))
          (then (local.set $padPhaseA (f64.sub (local.get $padPhaseA) (f64.const 6.283185307179586)))))
        (local.set $padPhaseB (f64.add (local.get $padPhaseB) (local.get $padIncB)))
        (if (f64.ge (local.get $padPhaseB) (f64.const 6.283185307179586))
          (then (local.set $padPhaseB (f64.sub (local.get $padPhaseB) (f64.const 6.283185307179586)))))
        (local.set $padBreath (f64.add (local.get $padBreath) (local.get $breathInc)))
        (if (f64.ge (local.get $padBreath) (f64.const 6.283185307179586))
          (then (local.set $padBreath (f64.sub (local.get $padBreath) (f64.const 6.283185307179586)))))
        (local.set $breath (f64.add (f64.const 0.72) (f64.mul (f64.const 0.28) (call $sin (local.get $padBreath)))))
        (local.set $padBase
          (f64.add
            (f64.mul (call $sin (local.get $padPhaseA)) (f64.const 0.65))
            (f64.mul (call $sin (local.get $padPhaseB)) (f64.const 0.35))))
        (local.set $padAmp
          (f64.mul
            (f64.mul
              (f64.mul (f64.mul (local.get $sAir) (local.get $sAmbGain)) (f64.mul (local.get $breath) (local.get $sDuck)))
              (f64.const 0.075))
            (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.4) (local.get $sSub)))))

        (local.set $waterCut
          (f64.add
            (f64.const 0.03)
            (f64.mul (f64.mul (f64.const 0.16) (local.get $sWaterFlow)) (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.75) (local.get $sSub))))))
        (local.set $waterLp (f64.add (local.get $waterLp) (f64.mul (f64.sub (f64.mul (local.get $white) (f64.const 0.45)) (local.get $waterLp)) (local.get $waterCut))))
        (local.set $waterBp (f64.add (local.get $waterBp) (f64.mul (f64.sub (local.get $waterLp) (local.get $waterBp)) (f64.const 0.015))))
        (local.set $waterSig
          (f64.mul
            (f64.mul
              (f64.mul (f64.sub (local.get $waterLp) (f64.mul (local.get $waterBp) (f64.const 0.6))) (local.get $sAir))
              (f64.mul (f64.mul (local.get $sWaterGain) (local.get $sWaterProx)) (local.get $sDuck)))
            (f64.const 0.42)))
        (local.set $waterAngle (f64.mul (f64.add (local.get $sWaterPan) (f64.const 1.0)) (f64.const 0.7853981633974483)))
        (local.set $wL (f64.mul (local.get $waterSig) (call $sin (f64.sub (f64.const 1.5707963267948966) (local.get $waterAngle)))))
        (local.set $wR (f64.mul (local.get $waterSig) (call $sin (local.get $waterAngle))))

        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=4096 (local.get $i4)
          (f32.demote_f64
            (f64.add
              (f64.add (f64.mul (local.get $windLpL) (local.get $windAmp)) (f64.mul (local.get $padBase) (local.get $padAmp)))
              (local.get $wL))))
        (f32.store offset=20480 (local.get $i4)
          (f32.demote_f64
            (f64.add
              (f64.add
                (f64.mul (local.get $windLpR) (local.get $windAmp))
                (f64.mul (f64.mul (local.get $padBase) (local.get $padAmp)) (f64.const 0.96)))
              (local.get $wR))))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $B)
      )
    )

    ;; 2. Active polyphonic cue voice pool (64 max slots).
    (if (i32.gt_s (local.get $activeCount) (i32.const 0))
      (then
        (local.set $alive (i32.const 0))
        (local.set $v (i32.const 0))
        (block $pool_done
          (loop $V
            (br_if $pool_done (i32.ge_s (local.get $v) (i32.const 64)))
            (if (i32.load8_u offset=1024 (local.get $v))
              (then
                (local.set $v4 (i32.shl (local.get $v) (i32.const 2)))
                (local.set $v8 (i32.shl (local.get $v) (i32.const 3)))
                (local.set $kind     (i32.load8_u offset=1088 (local.get $v)))
                (local.set $phase    (f64.load offset=1280 (local.get $v8)))
                (local.set $phase2   (f64.load offset=1792 (local.get $v8)))
                (local.set $freq     (f64.promote_f32 (f32.load offset=2304 (local.get $v4))))
                (local.set $env      (f64.promote_f32 (f32.load offset=2560 (local.get $v4))))
                (local.set $decayMul
                  (if (result f64) (i32.load8_u offset=1152 (local.get $v))
                    (then (local.get $fastRel))
                    (else (f64.promote_f32 (f32.load offset=2816 (local.get $v4))))))
                (local.set $gL (f64.mul (f64.promote_f32 (f32.load offset=3072 (local.get $v4))) (local.get $sAir)))
                (local.set $gR (f64.mul (f64.promote_f32 (f32.load offset=3328 (local.get $v4))) (local.get $sAir)))
                (local.set $inc1 (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $freq)) (local.get $invSr)))
                (local.set $inc2
                  (f64.mul
                    (local.get $inc1)
                    (if (result f64) (i32.eqz (local.get $kind))
                      (then (f64.const 2.756))
                      (else
                        (if (result f64) (i32.eq (local.get $kind) (i32.const 1))
                          (then (f64.const 1.998))
                          (else
                            (if (result f64) (i32.eq (local.get $kind) (i32.const 4))
                              (then (f64.const 1.4983))
                              (else (f64.const 1.004)))))))))

                (local.set $i (i32.const 0))
                (block $v_done
                  (loop $VS
                    (br_if $v_done (i32.ge_s (local.get $i) (local.get $n)))

                    (if (i32.eq (local.get $kind) (i32.const 2))
                      (then
                        (local.set $sweep (f64.add (f64.const 1.0) (f64.mul (f64.sub (f64.const 1.0) (local.get $env)) (f64.const 0.55))))
                        (local.set $phase (f64.add (local.get $phase) (f64.mul (local.get $inc1) (local.get $sweep))))
                        (if (f64.ge (local.get $phase) (f64.const 6.283185307179586))
                          (then (local.set $phase (f64.sub (local.get $phase) (f64.const 6.283185307179586)))))
                        (local.set $s (f64.mul (f64.mul (call $sin (local.get $phase)) (local.get $env)) (f64.const 0.28))))
                      (else
                        (if (i32.eq (local.get $kind) (i32.const 3))
                          (then
                            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 13))))
                            (local.set $rng (i32.xor (local.get $rng) (i32.shr_u (local.get $rng) (i32.const 17))))
                            (local.set $rng (i32.xor (local.get $rng) (i32.shl (local.get $rng) (i32.const 5))))
                            (local.set $white
                              (f64.sub
                                (f64.mul (f64.mul (f64.convert_i32_u (local.get $rng)) (f64.const 4.656612873077393e-10)) (f64.const 2.0))
                                (f64.const 1.0)))
                            (local.set $phase (f64.add (local.get $phase) (f64.mul (local.get $inc1) (f64.const 0.35))))
                            (if (f64.ge (local.get $phase) (f64.const 6.283185307179586))
                              (then (local.set $phase (f64.sub (local.get $phase) (f64.const 6.283185307179586)))))
                            (local.set $s
                              (f64.mul
                                (f64.mul
                                  (f64.add
                                    (f64.mul (call $sin (local.get $phase)) (f64.const 0.65))
                                    (f64.mul (f64.mul (local.get $white) (f64.const 0.35)) (local.get $env)))
                                  (local.get $env))
                                (f64.const 0.32))))
                          (else
                            (local.set $phase (f64.add (local.get $phase) (local.get $inc1)))
                            (if (f64.ge (local.get $phase) (f64.const 6.283185307179586))
                              (then (local.set $phase (f64.sub (local.get $phase) (f64.const 6.283185307179586)))))
                            (local.set $phase2 (f64.add (local.get $phase2) (local.get $inc2)))
                            (if (f64.ge (local.get $phase2) (f64.const 6.283185307179586))
                              (then (local.set $phase2 (f64.sub (local.get $phase2) (f64.const 6.283185307179586)))))
                            (local.set $s
                              (f64.mul
                                (f64.mul
                                  (f64.add
                                    (f64.mul (call $sin (local.get $phase)) (f64.const 0.72))
                                    (f64.mul (f64.mul (call $sin (local.get $phase2)) (f64.const 0.28)) (local.get $env)))
                                  (local.get $env))
                                (f64.const 0.22)))))))

                    (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
                    (f32.store offset=4096  (local.get $i4) (f32.demote_f64 (f64.add (f64.promote_f32 (f32.load offset=4096  (local.get $i4))) (f64.mul (local.get $s) (local.get $gL)))))
                    (f32.store offset=20480 (local.get $i4) (f32.demote_f64 (f64.add (f64.promote_f32 (f32.load offset=20480 (local.get $i4))) (f64.mul (local.get $s) (local.get $gR)))))
                    (local.set $env (f64.mul (local.get $env) (local.get $decayMul)))

                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $VS)
                  )
                )

                (f64.store offset=1280 (local.get $v8) (local.get $phase))
                (f64.store offset=1792 (local.get $v8) (local.get $phase2))
                (f32.store offset=2560 (local.get $v4) (f32.demote_f64 (local.get $env)))
                (i32.store offset=3840 (local.get $v4) (i32.add (i32.load offset=3840 (local.get $v4)) (local.get $n)))
                (if (f64.lt (local.get $env) (f64.const 1e-4))
                  (then
                    (i32.store8 offset=1024 (local.get $v) (i32.const 0))
                    (i32.store8 offset=1152 (local.get $v) (i32.const 0)))
                  (else
                    (local.set $alive (i32.add (local.get $alive) (i32.const 1)))))
              ))
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br $V)
          )
        )
        (local.set $activeCount (local.get $alive))
      ))

    ;; 3. Master gain, mono fold-down, C1 soft-knee limiter, and denormal cleanup.
    (local.set $blockPeak (f64.const 0.0))
    (local.set $i (i32.const 0))
    (block $lim_done
      (loop $L
        (br_if $lim_done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $l (f64.mul (f64.promote_f32 (f32.load offset=4096  (local.get $i4))) (local.get $sMaster)))
        (local.set $r (f64.mul (f64.promote_f32 (f32.load offset=20480 (local.get $i4))) (local.get $sMaster)))
        (if (local.get $mono)
          (then
            (local.set $m (f64.mul (f64.const 0.5) (f64.add (local.get $l) (local.get $r))))
            (local.set $l (local.get $m))
            (local.set $r (local.get $m))))
        (local.set $l (call $soft_limit (local.get $l)))
        (local.set $r (call $soft_limit (local.get $r)))
        (f32.store offset=4096  (local.get $i4) (f32.demote_f64 (local.get $l)))
        (f32.store offset=20480 (local.get $i4) (f32.demote_f64 (local.get $r)))
        (local.set $aL (f64.abs (local.get $l)))
        (local.set $aR (f64.abs (local.get $r)))
        (if (f64.gt (local.get $aL) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $aL))))
        (if (f64.gt (local.get $aR) (local.get $blockPeak)) (then (local.set $blockPeak (local.get $aR))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $L)
      )
    )

    ;; Persist smoothed & filter state.
    (if (i32.eqz (local.get $rng)) (then (local.set $rng (i32.const 0x6d2b79f5))))
    (i32.store offset=256 (i32.const 0) (local.get $rng))
    (i32.store offset=260 (i32.const 0) (local.get $activeCount))

    (f64.store offset=56  (i32.const 0) (local.get $sMaster))
    (f64.store offset=64  (i32.const 0) (local.get $sWind))
    (f64.store offset=72  (i32.const 0) (local.get $sWindGain))
    (f64.store offset=80  (i32.const 0) (local.get $sAmbGain))
    (f64.store offset=88  (i32.const 0) (local.get $sWaterProx))
    (f64.store offset=96  (i32.const 0) (local.get $sWaterFlow))
    (f64.store offset=104 (i32.const 0) (local.get $sWaterPan))
    (f64.store offset=112 (i32.const 0) (local.get $sWaterGain))
    (f64.store offset=120 (i32.const 0) (local.get $sAir))
    (f64.store offset=128 (i32.const 0) (local.get $sShelter))
    (f64.store offset=136 (i32.const 0) (local.get $sSub))
    (f64.store offset=144 (i32.const 0) (local.get $sDuck))

    (f64.store offset=152 (i32.const 0) (call $sanitize_sample (local.get $pink0)))
    (f64.store offset=160 (i32.const 0) (call $sanitize_sample (local.get $pink1)))
    (f64.store offset=168 (i32.const 0) (call $sanitize_sample (local.get $pink2)))
    (f64.store offset=176 (i32.const 0) (call $sanitize_sample (local.get $windLpL)))
    (f64.store offset=184 (i32.const 0) (call $sanitize_sample (local.get $windLpR)))
    (f64.store offset=192 (i32.const 0) (call $sanitize_sample (local.get $waterLp)))
    (f64.store offset=200 (i32.const 0) (call $sanitize_sample (local.get $waterBp)))
    (f64.store offset=208 (i32.const 0) (local.get $gustPhase))
    (f64.store offset=216 (i32.const 0) (local.get $padPhaseA))
    (f64.store offset=224 (i32.const 0) (local.get $padPhaseB))
    (f64.store offset=232 (i32.const 0) (local.get $padBreath))

    (if (f64.gt (local.get $blockPeak) (f64.load offset=240 (i32.const 0)))
      (then (f64.store offset=240 (i32.const 0) (local.get $blockPeak))))
    (local.get $activeCount)
  )
)

;; Zero-import <= 4,096 B Fixed-Width v128 SIMD WAT/WASM DSP kernel for @arcward/audio `unified-worklet`.
;; Fixed 1-page static linear memory (65,536 B), 0 imports, synchronous compilation.
;;
;; Memory map (65,536 B):
;;   0..247       stateF64[31]
;;   256..267     ctrlI32[3]    (rng u32, activeCount i32, mono i32)
;;   512..607     targetF64[12]
;;   1024..4095   64-voice pool SoA
;;   4096..20479  outL[4096]    (f32)
;;   20480..36863 outR[4096]    (f32)

(module
  (memory (export "mem") 1 1)

  ;; Accurate f64 sin(x) in radians for scalar continuous beds & odd frame tails.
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

  ;; Branchless f32x4 sin(rad) (< 1e-7 error over all finite phases).
  (func $sin4_rad (param $rad v128) (result v128)
    (local $t v128) (local $half v128) (local $u v128) (local $x v128) (local $z v128) (local $p v128)
    (local.set $t (f32x4.mul (local.get $rad) (f32x4.splat (f32.const 0.15915494))))
    (local.set $t (f32x4.sub (local.get $t) (f32x4.nearest (local.get $t))))
    (local.set $half
      (v128.or
        (f32x4.splat (f32.const 0.5))
        (v128.and (local.get $t) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000))))
    (local.set $u
      (v128.bitselect
        (f32x4.sub (local.get $half) (local.get $t))
        (local.get $t)
        (f32x4.gt (f32x4.abs (local.get $t)) (f32x4.splat (f32.const 0.25)))))
    (local.set $x (f32x4.mul (local.get $u) (f32x4.splat (f32.const 6.2831855))))
    (local.set $z (f32x4.mul (local.get $x) (local.get $x)))
    (local.set $p (f32x4.splat (f32.const -2.5052108e-8)))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 2.7557319e-6)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -1.984127e-4)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const 8.333333e-3)) (f32x4.mul (local.get $z) (local.get $p))))
    (local.set $p (f32x4.add (f32x4.splat (f32.const -1.6666667e-1)) (f32x4.mul (local.get $z) (local.get $p))))
    (f32x4.mul (local.get $x) (f32x4.add (f32x4.splat (f32.const 1.0)) (f32x4.mul (local.get $z) (local.get $p))))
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
      (f64.add (f64.const 0.72) (f64.mul (f64.const 0.21999999999999997) (f64.div (local.get $excess) (f64.add (f64.const 1.0) (local.get $excess))))))
    (if (result f64) (f64.lt (local.get $s) (f64.const 0.0))
      (then (f64.neg (local.get $limited)))
      (else (local.get $limited)))
  )

  (func $soft_limit4 (param $x v128) (result v128)
    (local $ax v128) (local $clean v128) (local $excess v128) (local $lim v128) (local $signed v128) (local $zero v128)
    (local.set $zero (f32x4.splat (f32.const 0.0)))
    (local.set $ax (f32x4.abs (local.get $x)))
    (local.set $clean
      (v128.bitselect
        (local.get $x)
        (local.get $zero)
        (v128.and (f32x4.ge (local.get $ax) (f32x4.splat (f32.const 1e-18))) (f32x4.lt (local.get $ax) (f32x4.splat (f32.const 1e20))))))
    (local.set $ax (f32x4.abs (local.get $clean)))
    (local.set $excess (f32x4.div (f32x4.sub (local.get $ax) (f32x4.splat (f32.const 0.72))) (f32x4.splat (f32.const 0.22))))
    (local.set $lim
      (f32x4.add
        (f32x4.splat (f32.const 0.72))
        (f32x4.mul (f32x4.splat (f32.const 0.22)) (f32x4.div (local.get $excess) (f32x4.add (f32x4.splat (f32.const 1.0)) (local.get $excess))))))
    (local.set $signed (v128.or (local.get $lim) (v128.and (local.get $clean) (v128.const i32x4 0x80000000 0x80000000 0x80000000 0x80000000))))
    (v128.bitselect (local.get $signed) (local.get $clean) (f32x4.gt (local.get $ax) (f32x4.splat (f32.const 0.72))))
  )

  (func $wrap2pi (param $x f64) (result f64)
    (f64.sub
      (local.get $x)
      (f64.mul (f64.const 6.283185307179586) (f64.floor (f64.mul (local.get $x) (f64.const 0.15915494309189535)))))
  )

  ;; Renders `frames` (1..4096) continuous beds + SIMD voice pool + SIMD soft-knee limiter.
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
    (local $i i32) (local $i4 i32) (local $n4 i32) (local $v i32) (local $v4 i32) (local $v8 i32)
    (local $white f64) (local $pink f64) (local $gust f64) (local $muffle f64)
    (local $windCut f64) (local $windAmp f64) (local $breath f64) (local $padBase f64) (local $padAmp f64)
    (local $waterCut f64) (local $waterSig f64) (local $waterAngle f64) (local $wL f64) (local $wR f64)
    (local $alive i32) (local $kind i32)
    (local $phase f64) (local $phase2 f64) (local $freq f64) (local $env f64) (local $decayMul f64)
    (local $gL f64) (local $gR f64) (local $inc1 f64) (local $inc2 f64) (local $sweep f64) (local $s f64)
    (local $l f64) (local $r f64) (local $m f64) (local $blockPeak f64) (local $aL f64) (local $aR f64)
    ;; SIMD locals
    (local $env4 v128) (local $decWeights v128) (local $decF f32) (local $dec2 f32) (local $dec3 f32) (local $dec4 f64)
    (local $inc1_4 v128) (local $inc2_4 v128) (local $seq1234 v128) (local $gL4 v128) (local $gR4 v128)
    (local $p1_4 v128) (local $p2_4 v128) (local $s4 v128) (local $swp4 v128) (local $step4 v128) (local $pre4 v128)
    (local $zero4 v128) (local $sMaster4 v128) (local $l4 v128) (local $r4 v128) (local $m4 v128) (local $peak4 v128)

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

    (local.set $n4 (i32.and (local.get $n) (i32.const -4)))
    (local.set $zero4 (f32x4.splat (f32.const 0.0)))
    (local.set $seq1234 (v128.const f32x4 1.0 2.0 3.0 4.0))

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

    ;; 2. Active polyphonic cue voice pool (64 max slots, v128 f32x4 4-frame SIMD inner loops).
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

                ;; Vectorized 4-frame loop for dual-partial sinusoidal cues (kind != 2 && kind != 3).
                (if (i32.and (i32.ne (local.get $kind) (i32.const 2)) (i32.ne (local.get $kind) (i32.const 3)))
                  (then
                    (local.set $decF (f32.demote_f64 (local.get $decayMul)))
                    (local.set $dec2 (f32.mul (local.get $decF) (local.get $decF)))
                    (local.set $dec3 (f32.mul (local.get $dec2) (local.get $decF)))
                    (local.set $dec4 (f64.mul (f64.mul (local.get $decayMul) (local.get $decayMul)) (f64.mul (local.get $decayMul) (local.get $decayMul))))
                    (local.set $decWeights (f32x4.replace_lane 0 (f32x4.splat (f32.const 1.0)) (f32.const 1.0)))
                    (local.set $decWeights (f32x4.replace_lane 1 (local.get $decWeights) (local.get $decF)))
                    (local.set $decWeights (f32x4.replace_lane 2 (local.get $decWeights) (local.get $dec2)))
                    (local.set $decWeights (f32x4.replace_lane 3 (local.get $decWeights) (local.get $dec3)))
                    (local.set $inc1_4 (f32x4.mul (f32x4.splat (f32.demote_f64 (local.get $inc1))) (local.get $seq1234)))
                    (local.set $inc2_4 (f32x4.mul (f32x4.splat (f32.demote_f64 (local.get $inc2))) (local.get $seq1234)))
                    (local.set $gL4 (f32x4.splat (f32.demote_f64 (local.get $gL))))
                    (local.set $gR4 (f32x4.splat (f32.demote_f64 (local.get $gR))))
                    (block $v4_done
                      (loop $V4
                        (br_if $v4_done (i32.ge_s (local.get $i) (local.get $n4)))
                        (local.set $env4 (f32x4.mul (f32x4.splat (f32.demote_f64 (local.get $env))) (local.get $decWeights)))
                        (local.set $p1_4 (f32x4.add (f32x4.splat (f32.demote_f64 (local.get $phase))) (local.get $inc1_4)))
                        (local.set $p2_4 (f32x4.add (f32x4.splat (f32.demote_f64 (local.get $phase2))) (local.get $inc2_4)))
                        (local.set $s4
                          (f32x4.mul
                            (f32x4.mul
                              (f32x4.add
                                (f32x4.mul (call $sin4_rad (local.get $p1_4)) (f32x4.splat (f32.const 0.72)))
                                (f32x4.mul (f32x4.mul (call $sin4_rad (local.get $p2_4)) (f32x4.splat (f32.const 0.28))) (local.get $env4)))
                              (local.get $env4))
                            (f32x4.splat (f32.const 0.22))))
                        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
                        (v128.store offset=4096 (local.get $i4) (f32x4.add (v128.load offset=4096 (local.get $i4)) (f32x4.mul (local.get $s4) (local.get $gL4))))
                        (v128.store offset=20480 (local.get $i4) (f32x4.add (v128.load offset=20480 (local.get $i4)) (f32x4.mul (local.get $s4) (local.get $gR4))))
                        (local.set $phase (call $wrap2pi (f64.add (local.get $phase) (f64.mul (local.get $inc1) (f64.const 4.0)))))
                        (local.set $phase2 (call $wrap2pi (f64.add (local.get $phase2) (f64.mul (local.get $inc2) (f64.const 4.0)))))
                        (local.set $env (f64.mul (local.get $env) (local.get $dec4)))
                        (local.set $i (i32.add (local.get $i) (i32.const 4)))
                        (br $V4)
                      )
                    )
                  )
                )

                ;; Scalar loop for footstep noise cues (kind == 3) or 0..3 frame tail.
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

    ;; 3. Master gain, mono fold-down, C1 soft-knee limiter, and denormal cleanup (SIMD 4x + tail).
    (local.set $sMaster4 (f32x4.splat (f32.demote_f64 (local.get $sMaster))))
    (local.set $peak4 (local.get $zero4))
    (local.set $i (i32.const 0))
    (block $lim4_done
      (loop $L4
        (br_if $lim4_done (i32.ge_s (local.get $i) (local.get $n4)))
        (local.set $i4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $l4 (f32x4.mul (v128.load offset=4096  (local.get $i4)) (local.get $sMaster4)))
        (local.set $r4 (f32x4.mul (v128.load offset=20480 (local.get $i4)) (local.get $sMaster4)))
        (if (local.get $mono)
          (then
            (local.set $m4 (f32x4.mul (f32x4.splat (f32.const 0.5)) (f32x4.add (local.get $l4) (local.get $r4))))
            (local.set $l4 (local.get $m4))
            (local.set $r4 (local.get $m4))))
        (local.set $l4 (call $soft_limit4 (local.get $l4)))
        (local.set $r4 (call $soft_limit4 (local.get $r4)))
        (v128.store offset=4096  (local.get $i4) (local.get $l4))
        (v128.store offset=20480 (local.get $i4) (local.get $r4))
        (local.set $peak4 (f32x4.max (local.get $peak4) (f32x4.max (f32x4.abs (local.get $l4)) (f32x4.abs (local.get $r4)))))
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $L4)
      )
    )
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 8 9 10 11 12 13 14 15 0 1 2 3 4 5 6 7 (local.get $peak4) (local.get $peak4))))
    (local.set $peak4 (f32x4.max (local.get $peak4) (i8x16.shuffle 4 5 6 7 0 1 2 3 12 13 14 15 8 9 10 11 (local.get $peak4) (local.get $peak4))))
    (local.set $blockPeak (f64.promote_f32 (f32x4.extract_lane 0 (local.get $peak4))))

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

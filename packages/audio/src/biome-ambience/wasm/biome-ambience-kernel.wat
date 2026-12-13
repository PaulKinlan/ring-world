;; Zero-import, static 1-page WebAssembly DSP kernel for `BiomeAmbienceEngine`
;; (`packages/audio/src/biome-ambience/wasm/biome-ambience-kernel.wat`, Refs #736, #2219).
;;
;; Linear memory layout (1 page = 65,536 bytes, 0 memory.grow):
;;   0..63       scalI32 / rngU32 (16 x i32):
;;                 [0]=rngState (u32), [1]=mono, [2]=reducedMotion, [3]=anyChirpActive,
;;                 [4]=chirp0.active, [5]=chirp0.samplesLeft, [6]=chirp0.totalSamples,
;;                 [7]=chirp1.active, [8]=chirp1.samplesLeft, [9]=chirp1.totalSamples
;;   64..575     scalF64 (64 x f64, byte offset = 64 + idx * 8):
;;                 [0]=sampleRate, [1]=invSampleRate,
;;                 [2]=coastalEnv, [3]=canopyEnv, [4]=alpineEnv, [5]=avianEnv,
;;                 [6]=cricketEnv, [7]=axialEnv, [8]=outScale,
;;                 [9]=surfLpL1, [10]=surfLpL2, [11]=surfLpR1, [12]=surfLpR2,
;;                 [13]=surfPhaseL, [14]=surfPhaseR,
;;                 [15]=canopyLowL, [16]=canopyBandL, [17]=canopyLowR, [18]=canopyBandR,
;;                 [19]=alpineLowL, [20]=alpineBandL, [21]=alpineLowR, [22]=alpineBandR,
;;                 [23]=cricketPhaseA, [24]=cricketPhaseB, [25]=cricketModPhase,
;;                 [26]=axialPhase1, [27]=axialPhase2, [28]=axialPhase3, [29]=blockPeak,
;;                 [30..34]=chirp0 (phase, incStart, incEnd, ampL, ampR),
;;                 [35..39]=chirp1 (phase, incStart, incEnd, ampL, ampR),
;;                 [40..46]=targets (coastal, canopy, alpine, avian, cricket, axial, outScale),
;;                 [47]=rampAlpha, [48]=surfLpCoeff, [49]=surfLfoIncL, [50]=surfLfoIncR,
;;                 [51]=canopyF, [52]=alpineF, [53]=cricketIncA, [54]=cricketIncB,
;;                 [55]=cricketModInc, [56]=axialInc1, [57]=axialInc2, [58]=axialInc3,
;;                 [59]=chirpProb
;;   2048..18431 outL (4096 x f32)
;;   18432..34815 outR (4096 x f32)
(module
  (memory (export "mem") 1 1)

  ;; xorshift32 matching BiomeAmbienceEngine.#nextUint32()
  (func $nextU32 (result i32)
    (local $x i32)
    (local.set $x (i32.load (i32.const 0)))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
    (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
    (if (i32.eqz (local.get $x))
      (then (local.set $x (i32.const 1)))
    )
    (i32.store (i32.const 0) (local.get $x))
    (local.get $x)
  )

  (func $nextUnit (result f64)
    (f64.mul
      (f64.convert_i32_u (call $nextU32))
      (f64.const 2.3283064365386963e-10)
    )
  )

  (func $nextSigned (result f64)
    (f64.sub
      (f64.mul (call $nextUnit) (f64.const 2.0))
      (f64.const 1.0)
    )
  )

  ;; Trap-free quadrant-folded 13th-degree odd Taylor sin(x) (< 2e-11 max error)
  (func $sin (param $x f64) (result f64)
    (local $k f64)
    (local $y f64)
    (local $x2 f64)
    ;; Guard NaN / Inf / huge inputs
    (if (i32.or (f64.ne (local.get $x) (local.get $x))
                (f64.gt (f64.abs (local.get $x)) (f64.const 1e12)))
      (then (return (f64.const 0.0)))
    )
    ;; Reduce x modulo 2*pi to [-pi, pi]
    (local.set $k
      (f64.nearest (f64.mul (local.get $x) (f64.const 0.15915494309189535)))
    )
    (local.set $y
      (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 6.283185307179586)))
    )
    ;; Fold [-pi, pi] into [-pi/2, pi/2]
    (if (f64.gt (local.get $y) (f64.const 1.5707963267948966))
      (then (local.set $y (f64.sub (f64.const 3.141592653589793) (local.get $y))))
      (else
        (if (f64.lt (local.get $y) (f64.const -1.5707963267948966))
          (then (local.set $y (f64.sub (f64.const -3.141592653589793) (local.get $y))))
        )
      )
    )
    (local.set $x2 (f64.mul (local.get $y) (local.get $y)))
    (f64.mul
      (local.get $y)
      (f64.add
        (f64.const 1.0)
        (f64.mul
          (local.get $x2)
          (f64.add
            (f64.const -0.16666666666666666)
            (f64.mul
              (local.get $x2)
              (f64.add
                (f64.const 0.008333333333333333)
                (f64.mul
                  (local.get $x2)
                  (f64.add
                    (f64.const -0.0001984126984126984)
                    (f64.mul
                      (local.get $x2)
                      (f64.add
                        (f64.const 2.7557319223985893e-6)
                        (f64.mul
                          (local.get $x2)
                          (f64.add
                            (f64.const -2.505210838544172e-8)
                            (f64.mul (local.get $x2) (f64.const 1.6059043836821613e-10))
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
    )
  )

  ;; Soft-knee limiter (0.68..0.90) with NaN/Inf guard
  (func $softLimit (param $x f64) (result f64)
    (local $ax f64)
    (local $excess f64)
    (local $lim f64)
    ;; Non-finite guard: x - x != 0 catches NaN and +-Infinity
    (if (f64.ne (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (if (f64.le (local.get $ax) (f64.const 0.68))
      (then (return (local.get $x)))
    )
    (local.set $excess
      (f64.div (f64.sub (local.get $ax) (f64.const 0.68)) (f64.const 0.22))
    )
    (local.set $lim
      (f64.add
        (f64.const 0.68)
        (f64.div
          (f64.mul (f64.const 0.22) (local.get $excess))
          (f64.add (f64.const 1.0) (local.get $excess))
        )
      )
    )
    (select
      (f64.neg (local.get $lim))
      (local.get $lim)
      (f64.lt (local.get $x) (f64.const 0.0))
    )
  )

  (func $flushDenorm (param $x f64) (result f64)
    (select
      (f64.const 0.0)
      (local.get $x)
      (f64.lt (f64.abs (local.get $x)) (f64.const 1e-24))
    )
  )

  ;; Spawn an avian chirp into first inactive slot (0 or 1), exact RNG order as TS #spawnChirp
  (func $spawnChirp (param $mono i32) (param $red i32)
    (local $slot i32)
    (local $iBase i32)
    (local $fBase i32)
    (local $durS f64)
    (local $baseHz f64)
    (local $glide f64)
    (local $pan f64)
    (local $angle f64)
    (local $amp f64)
    (local $tot i32)
    (local $invSr f64)
    (local $endHz f64)

    (if (i32.eqz (i32.load (i32.const 16)))
      (then (local.set $slot (i32.const 0)))
      (else
        (if (i32.eqz (i32.load (i32.const 28)))
          (then (local.set $slot (i32.const 1)))
          (else (return))
        )
      )
    )

    (local.set $durS (f64.add (f64.const 0.08) (f64.mul (call $nextUnit) (f64.const 0.11))))
    (local.set $baseHz (f64.add (f64.const 1950.0) (f64.mul (call $nextUnit) (f64.const 1450.0))))
    (local.set $glide
      (f64.mul
        (f64.sub (call $nextUnit) (f64.const 0.35))
        (select (f64.const 160.0) (f64.const 520.0) (local.get $red))
      )
    )
    (if (i32.or (local.get $mono) (local.get $red))
      (then (local.set $pan (f64.const 0.0)))
      (else
        (local.set $pan
          (f64.mul
            (f64.sub (f64.mul (call $nextUnit) (f64.const 2.0)) (f64.const 1.0))
            (f64.const 0.65)
          )
        )
      )
    )
    (local.set $angle
      (f64.mul
        (f64.mul (f64.add (local.get $pan) (f64.const 1.0)) (f64.const 0.25))
        (f64.const 3.141592653589793)
      )
    )
    (local.set $amp (f64.add (f64.const 0.065) (f64.mul (call $nextUnit) (f64.const 0.045))))

    ;; totalSamples = max(64, floor(durS * sampleRate))
    (local.set $tot
      (i32.trunc_f64_s
        (f64.floor (f64.mul (local.get $durS) (f64.load (i32.const 64))))
      )
    )
    (if (i32.lt_s (local.get $tot) (i32.const 64))
      (then (local.set $tot (i32.const 64)))
    )

    ;; slot 0: iBase=16, fBase=304 (64 + 30*8); slot 1: iBase=28, fBase=344 (64 + 35*8)
    (local.set $iBase (select (i32.const 28) (i32.const 16) (local.get $slot)))
    (local.set $fBase (select (i32.const 344) (i32.const 304) (local.get $slot)))

    (i32.store (local.get $iBase) (i32.const 1))
    (i32.store (i32.add (local.get $iBase) (i32.const 4)) (local.get $tot))
    (i32.store (i32.add (local.get $iBase) (i32.const 8)) (local.get $tot))

    (local.set $invSr (f64.load (i32.const 72)))
    (local.set $endHz (f64.max (f64.const 1100.0) (f64.add (local.get $baseHz) (local.get $glide))))

    ;; phase = 0
    (f64.store (local.get $fBase) (f64.const 0.0))
    ;; incStart = TWO_PI * baseHz * invSr
    (f64.store
      (i32.add (local.get $fBase) (i32.const 8))
      (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $baseHz)) (local.get $invSr))
    )
    ;; incEnd = TWO_PI * max(1100, baseHz + glide) * invSr
    (f64.store
      (i32.add (local.get $fBase) (i32.const 16))
      (f64.mul (f64.mul (f64.const 6.283185307179586) (local.get $endHz)) (local.get $invSr))
    )
    ;; ampL = amp * cos(angle) = amp * sin(angle + pi/2)
    (f64.store
      (i32.add (local.get $fBase) (i32.const 24))
      (f64.mul (local.get $amp) (call $sin (f64.add (local.get $angle) (f64.const 1.5707963267948966))))
    )
    ;; ampR = amp * sin(angle)
    (f64.store
      (i32.add (local.get $fBase) (i32.const 32))
      (f64.mul (local.get $amp) (call $sin (local.get $angle)))
    )
  )

  ;; Step one chirp slot (iBase = 16 or 28, fBase = 304 or 344); adds to sumL/sumR via scratch globals or returns alive
  ;; Inline inside renderBlock for speed and simplicity.
  (func (export "renderBlock") (param $count i32) (param $resetPeak i32) (param $finalize i32)
    (local $i i32)
    (local $mono i32)
    (local $red i32)
    (local $anyChirp i32)
    (local $liveCount i32)
    (local $cIdx i32)
    (local $iBase i32)
    (local $fBase i32)
    (local $left i32)
    (local $tot i32)

    ;; Envelopes
    (local $coastalEnv f64)
    (local $canopyEnv f64)
    (local $alpineEnv f64)
    (local $avianEnv f64)
    (local $cricketEnv f64)
    (local $axialEnv f64)
    (local $outScale f64)

    ;; Filter & oscillator state
    (local $surfLpL1 f64)
    (local $surfLpL2 f64)
    (local $surfLpR1 f64)
    (local $surfLpR2 f64)
    (local $surfPhaseL f64)
    (local $surfPhaseR f64)
    (local $canopyLowL f64)
    (local $canopyBandL f64)
    (local $canopyLowR f64)
    (local $canopyBandR f64)
    (local $alpineLowL f64)
    (local $alpineBandL f64)
    (local $alpineLowR f64)
    (local $alpineBandR f64)
    (local $cricketPhaseA f64)
    (local $cricketPhaseB f64)
    (local $cricketModPhase f64)
    (local $axialPhase1 f64)
    (local $axialPhase2 f64)
    (local $axialPhase3 f64)
    (local $blockPeak f64)

    ;; Block targets & coeffs
    (local $tCoastal f64)
    (local $tCanopy f64)
    (local $tAlpine f64)
    (local $tAvian f64)
    (local $tCricket f64)
    (local $tAxial f64)
    (local $tOutScale f64)
    (local $rampAlpha f64)
    (local $surfLpCoeff f64)
    (local $surfLfoIncL f64)
    (local $surfLfoIncR f64)
    (local $canopyF f64)
    (local $alpineF f64)
    (local $cricketIncA f64)
    (local $cricketIncB f64)
    (local $cricketModInc f64)
    (local $axialInc1 f64)
    (local $axialInc2 f64)
    (local $axialInc3 f64)
    (local $chirpProb f64)

    ;; Per-sample temps
    (local $nL f64)
    (local $nR f64)
    (local $sumL f64)
    (local $sumR f64)
    (local $surgeL f64)
    (local $surgeR f64)
    (local $hp f64)
    (local $prog f64)
    (local $cPhase f64)
    (local $sig f64)
    (local $pulse f64)
    (local $crA f64)
    (local $crB f64)
    (local $hum f64)
    (local $finalL f64)
    (local $finalR f64)
    (local $aL f64)
    (local $aR f64)

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return))
    )
    (if (i32.gt_s (local.get $count) (i32.const 4096))
      (then (local.set $count (i32.const 4096)))
    )

    ;; Load control flags
    (local.set $mono (i32.load (i32.const 4)))
    (local.set $red (i32.load (i32.const 8)))
    (local.set $anyChirp (i32.load (i32.const 12)))

    ;; Load persistent state
    (local.set $coastalEnv (f64.load (i32.const 80)))
    (local.set $canopyEnv (f64.load (i32.const 88)))
    (local.set $alpineEnv (f64.load (i32.const 96)))
    (local.set $avianEnv (f64.load (i32.const 104)))
    (local.set $cricketEnv (f64.load (i32.const 112)))
    (local.set $axialEnv (f64.load (i32.const 120)))
    (local.set $outScale (f64.load (i32.const 128)))
    (local.set $surfLpL1 (f64.load (i32.const 136)))
    (local.set $surfLpL2 (f64.load (i32.const 144)))
    (local.set $surfLpR1 (f64.load (i32.const 152)))
    (local.set $surfLpR2 (f64.load (i32.const 160)))
    (local.set $surfPhaseL (f64.load (i32.const 168)))
    (local.set $surfPhaseR (f64.load (i32.const 176)))
    (local.set $canopyLowL (f64.load (i32.const 184)))
    (local.set $canopyBandL (f64.load (i32.const 192)))
    (local.set $canopyLowR (f64.load (i32.const 200)))
    (local.set $canopyBandR (f64.load (i32.const 208)))
    (local.set $alpineLowL (f64.load (i32.const 216)))
    (local.set $alpineBandL (f64.load (i32.const 224)))
    (local.set $alpineLowR (f64.load (i32.const 232)))
    (local.set $alpineBandR (f64.load (i32.const 240)))
    (local.set $cricketPhaseA (f64.load (i32.const 248)))
    (local.set $cricketPhaseB (f64.load (i32.const 256)))
    (local.set $cricketModPhase (f64.load (i32.const 264)))
    (local.set $axialPhase1 (f64.load (i32.const 272)))
    (local.set $axialPhase2 (f64.load (i32.const 280)))
    (local.set $axialPhase3 (f64.load (i32.const 288)))
    (local.set $blockPeak
      (select (f64.const 0.0) (f64.load (i32.const 296)) (local.get $resetPeak))
    )

    ;; Load block targets & coeffs (indices 40..59 => byte offsets 384..536)
    (local.set $tCoastal (f64.load (i32.const 384)))
    (local.set $tCanopy (f64.load (i32.const 392)))
    (local.set $tAlpine (f64.load (i32.const 400)))
    (local.set $tAvian (f64.load (i32.const 408)))
    (local.set $tCricket (f64.load (i32.const 416)))
    (local.set $tAxial (f64.load (i32.const 424)))
    (local.set $tOutScale (f64.load (i32.const 432)))
    (local.set $rampAlpha (f64.load (i32.const 440)))
    (local.set $surfLpCoeff (f64.load (i32.const 448)))
    (local.set $surfLfoIncL (f64.load (i32.const 456)))
    (local.set $surfLfoIncR (f64.load (i32.const 464)))
    (local.set $canopyF (f64.load (i32.const 472)))
    (local.set $alpineF (f64.load (i32.const 480)))
    (local.set $cricketIncA (f64.load (i32.const 488)))
    (local.set $cricketIncB (f64.load (i32.const 496)))
    (local.set $cricketModInc (f64.load (i32.const 504)))
    (local.set $axialInc1 (f64.load (i32.const 512)))
    (local.set $axialInc2 (f64.load (i32.const 520)))
    (local.set $axialInc3 (f64.load (i32.const 528)))
    (local.set $chirpProb (f64.load (i32.const 536)))

    (local.set $i (i32.const 0))
    (loop $sampleLoop
      ;; Smooth exponential ramps
      (local.set $coastalEnv
        (f64.add (local.get $coastalEnv)
          (f64.mul (f64.sub (local.get $tCoastal) (local.get $coastalEnv)) (local.get $rampAlpha)))
      )
      (local.set $canopyEnv
        (f64.add (local.get $canopyEnv)
          (f64.mul (f64.sub (local.get $tCanopy) (local.get $canopyEnv)) (local.get $rampAlpha)))
      )
      (local.set $alpineEnv
        (f64.add (local.get $alpineEnv)
          (f64.mul (f64.sub (local.get $tAlpine) (local.get $alpineEnv)) (local.get $rampAlpha)))
      )
      (local.set $avianEnv
        (f64.add (local.get $avianEnv)
          (f64.mul (f64.sub (local.get $tAvian) (local.get $avianEnv)) (local.get $rampAlpha)))
      )
      (local.set $cricketEnv
        (f64.add (local.get $cricketEnv)
          (f64.mul (f64.sub (local.get $tCricket) (local.get $cricketEnv)) (local.get $rampAlpha)))
      )
      (local.set $axialEnv
        (f64.add (local.get $axialEnv)
          (f64.mul (f64.sub (local.get $tAxial) (local.get $axialEnv)) (local.get $rampAlpha)))
      )
      (local.set $outScale
        (f64.add (local.get $outScale)
          (f64.mul (f64.sub (local.get $tOutScale) (local.get $outScale)) (local.get $rampAlpha)))
      )

      (local.set $nL (call $nextSigned))
      (if (local.get $mono)
        (then (local.set $nR (local.get $nL)))
        (else (local.set $nR (call $nextSigned)))
      )

      (local.set $sumL (f64.const 0.0))
      (local.set $sumR (f64.const 0.0))

      ;; 1. Coastal Surf & Ocean Wash
      (if (f64.gt (local.get $coastalEnv) (f64.const 1e-5))
        (then
          (local.set $surfLpL1
            (f64.add (local.get $surfLpL1)
              (f64.mul (f64.sub (local.get $nL) (local.get $surfLpL1)) (local.get $surfLpCoeff)))
          )
          (local.set $surfLpL2
            (f64.add (local.get $surfLpL2)
              (f64.mul (f64.sub (local.get $surfLpL1) (local.get $surfLpL2)) (local.get $surfLpCoeff)))
          )
          (local.set $surfLpR1
            (f64.add (local.get $surfLpR1)
              (f64.mul (f64.sub (local.get $nR) (local.get $surfLpR1)) (local.get $surfLpCoeff)))
          )
          (local.set $surfLpR2
            (f64.add (local.get $surfLpR2)
              (f64.mul (f64.sub (local.get $surfLpR1) (local.get $surfLpR2)) (local.get $surfLpCoeff)))
          )

          (local.set $surgeL (f64.const 0.78))
          (local.set $surgeR (f64.const 0.78))
          (if (f64.gt (local.get $surfLfoIncL) (f64.const 0.0))
            (then
              (local.set $surfPhaseL (f64.add (local.get $surfPhaseL) (local.get $surfLfoIncL)))
              (if (f64.ge (local.get $surfPhaseL) (f64.const 6.283185307179586))
                (then (local.set $surfPhaseL (f64.sub (local.get $surfPhaseL) (f64.const 6.283185307179586))))
              )
              (local.set $surfPhaseR (f64.add (local.get $surfPhaseR) (local.get $surfLfoIncR)))
              (if (f64.ge (local.get $surfPhaseR) (f64.const 6.283185307179586))
                (then (local.set $surfPhaseR (f64.sub (local.get $surfPhaseR) (f64.const 6.283185307179586))))
              )
              (local.set $surgeL
                (f64.add (f64.const 0.62) (f64.mul (f64.const 0.38) (call $sin (local.get $surfPhaseL))))
              )
              (if (local.get $mono)
                (then (local.set $surgeR (local.get $surgeL)))
                (else
                  (local.set $surgeR
                    (f64.add (f64.const 0.62) (f64.mul (f64.const 0.38) (call $sin (local.get $surfPhaseR))))
                  )
                )
              )
            )
          )
          (local.set $sumL
            (f64.add (local.get $sumL)
              (f64.mul (f64.mul (f64.mul (local.get $surfLpL2) (local.get $coastalEnv)) (f64.const 0.42)) (local.get $surgeL)))
          )
          (local.set $sumR
            (f64.add (local.get $sumR)
              (f64.mul (f64.mul (f64.mul (local.get $surfLpR2) (local.get $coastalEnv)) (f64.const 0.42)) (local.get $surgeR)))
          )
        )
      )

      ;; 2. Forest Canopy Rustle (SVF bandpass)
      (if (f64.gt (local.get $canopyEnv) (f64.const 1e-5))
        (then
          (local.set $hp
            (f64.sub
              (f64.sub (local.get $nL) (local.get $canopyLowL))
              (f64.mul (f64.const 0.62) (local.get $canopyBandL))
            )
          )
          (local.set $canopyBandL (f64.add (local.get $canopyBandL) (f64.mul (local.get $canopyF) (local.get $hp))))
          (local.set $canopyLowL (f64.add (local.get $canopyLowL) (f64.mul (local.get $canopyF) (local.get $canopyBandL))))

          (local.set $hp
            (f64.sub
              (f64.sub (local.get $nR) (local.get $canopyLowR))
              (f64.mul (f64.const 0.62) (local.get $canopyBandR))
            )
          )
          (local.set $canopyBandR (f64.add (local.get $canopyBandR) (f64.mul (local.get $canopyF) (local.get $hp))))
          (local.set $canopyLowR (f64.add (local.get $canopyLowR) (f64.mul (local.get $canopyF) (local.get $canopyBandR))))

          (local.set $sumL
            (f64.add (local.get $sumL) (f64.mul (f64.mul (local.get $canopyBandL) (local.get $canopyEnv)) (f64.const 0.16)))
          )
          (local.set $sumR
            (f64.add (local.get $sumR) (f64.mul (f64.mul (local.get $canopyBandR) (local.get $canopyEnv)) (f64.const 0.16)))
          )
        )
      )

      ;; 3. High-Altitude Alpine Wind & Thermal Hush
      (if (f64.gt (local.get $alpineEnv) (f64.const 1e-5))
        (then
          (local.set $hp
            (f64.sub
              (f64.sub (local.get $nL) (local.get $alpineLowL))
              (f64.mul (f64.const 0.14) (local.get $alpineBandL))
            )
          )
          (local.set $alpineBandL (f64.add (local.get $alpineBandL) (f64.mul (local.get $alpineF) (local.get $hp))))
          (local.set $alpineLowL (f64.add (local.get $alpineLowL) (f64.mul (local.get $alpineF) (local.get $alpineBandL))))

          (local.set $hp
            (f64.sub
              (f64.sub (local.get $nR) (local.get $alpineLowR))
              (f64.mul (f64.const 0.14) (local.get $alpineBandR))
            )
          )
          (local.set $alpineBandR (f64.add (local.get $alpineBandR) (f64.mul (local.get $alpineF) (local.get $hp))))
          (local.set $alpineLowR (f64.add (local.get $alpineLowR) (f64.mul (local.get $alpineF) (local.get $alpineBandR))))

          (local.set $sumL
            (f64.add (local.get $sumL)
              (f64.mul
                (f64.add
                  (f64.mul (local.get $alpineBandL) (f64.const 0.18))
                  (f64.mul (local.get $alpineLowL) (f64.const 0.06))
                )
                (local.get $alpineEnv)
              )
            )
          )
          (local.set $sumR
            (f64.add (local.get $sumR)
              (f64.mul
                (f64.add
                  (f64.mul (local.get $alpineBandR) (f64.const 0.18))
                  (f64.mul (local.get $alpineLowR) (f64.const 0.06))
                )
                (local.get $alpineEnv)
              )
            )
          )
        )
      )

      ;; 4a. Sparse Dawn/Dusk Distant Avian Chorus (2-slot chirps)
      (if (f64.gt (local.get $chirpProb) (f64.const 0.0))
        (then
          (if (f64.lt (call $nextUnit) (local.get $chirpProb))
            (then
              (call $spawnChirp (local.get $mono) (local.get $red))
              (local.set $anyChirp (i32.const 1))
            )
          )
        )
      )
      (if (local.get $anyChirp)
        (then
          (local.set $liveCount (i32.const 0))
          (local.set $cIdx (i32.const 0))
          (loop $chirpLoop
            (local.set $iBase (select (i32.const 28) (i32.const 16) (local.get $cIdx)))
            (if (i32.load (local.get $iBase))
              (then
                (local.set $fBase (select (i32.const 344) (i32.const 304) (local.get $cIdx)))
                (local.set $left (i32.load (i32.add (local.get $iBase) (i32.const 4))))
                (local.set $tot (i32.load (i32.add (local.get $iBase) (i32.const 8))))
                (local.set $prog
                  (f64.sub (f64.const 1.0)
                    (f64.div (f64.convert_i32_s (local.get $left)) (f64.convert_i32_s (local.get $tot)))
                  )
                )
                (local.set $cPhase
                  (f64.add
                    (f64.load (local.get $fBase))
                    (f64.add
                      (f64.load (i32.add (local.get $fBase) (i32.const 8)))
                      (f64.mul
                        (f64.sub
                          (f64.load (i32.add (local.get $fBase) (i32.const 16)))
                          (f64.load (i32.add (local.get $fBase) (i32.const 8)))
                        )
                        (local.get $prog)
                      )
                    )
                  )
                )
                (if (f64.ge (local.get $cPhase) (f64.const 6.283185307179586))
                  (then (local.set $cPhase (f64.sub (local.get $cPhase) (f64.const 6.283185307179586))))
                )
                (f64.store (local.get $fBase) (local.get $cPhase))
                (local.set $sig
                  (f64.mul
                    (f64.mul
                      (call $sin (local.get $cPhase))
                      (call $sin (f64.mul (f64.const 3.141592653589793) (local.get $prog)))
                    )
                    (local.get $avianEnv)
                  )
                )
                (local.set $sumL
                  (f64.add (local.get $sumL)
                    (f64.mul (local.get $sig) (f64.load (i32.add (local.get $fBase) (i32.const 24))))
                  )
                )
                (local.set $sumR
                  (f64.add (local.get $sumR)
                    (f64.mul (local.get $sig) (f64.load (i32.add (local.get $fBase) (i32.const 32))))
                  )
                )
                (local.set $left (i32.sub (local.get $left) (i32.const 1)))
                (i32.store (i32.add (local.get $iBase) (i32.const 4)) (local.get $left))
                (if (i32.le_s (local.get $left) (i32.const 0))
                  (then (i32.store (local.get $iBase) (i32.const 0)))
                  (else (local.set $liveCount (i32.add (local.get $liveCount) (i32.const 1))))
                )
              )
            )
            (local.set $cIdx (i32.add (local.get $cIdx) (i32.const 1)))
            (br_if $chirpLoop (i32.lt_s (local.get $cIdx) (i32.const 2)))
          )
          (local.set $anyChirp (i32.gt_s (local.get $liveCount) (i32.const 0)))
        )
      )

      ;; 4b. Distant Twilight Crickets
      (if (f64.gt (local.get $cricketEnv) (f64.const 1e-5))
        (then
          (local.set $cricketPhaseA (f64.add (local.get $cricketPhaseA) (local.get $cricketIncA)))
          (if (f64.ge (local.get $cricketPhaseA) (f64.const 6.283185307179586))
            (then (local.set $cricketPhaseA (f64.sub (local.get $cricketPhaseA) (f64.const 6.283185307179586))))
          )
          (local.set $cricketPhaseB (f64.add (local.get $cricketPhaseB) (local.get $cricketIncB)))
          (if (f64.ge (local.get $cricketPhaseB) (f64.const 6.283185307179586))
            (then (local.set $cricketPhaseB (f64.sub (local.get $cricketPhaseB) (f64.const 6.283185307179586))))
          )
          (local.set $cricketModPhase (f64.add (local.get $cricketModPhase) (local.get $cricketModInc)))
          (if (f64.ge (local.get $cricketModPhase) (f64.const 6.283185307179586))
            (then (local.set $cricketModPhase (f64.sub (local.get $cricketModPhase) (f64.const 6.283185307179586))))
          )
          (if (local.get $red)
            (then (local.set $pulse (f64.const 0.55)))
            (else (local.set $pulse (f64.max (f64.const 0.0) (call $sin (local.get $cricketModPhase)))))
          )
          (local.set $crA
            (f64.mul
              (f64.mul (f64.mul (call $sin (local.get $cricketPhaseA)) (local.get $pulse)) (local.get $cricketEnv))
              (f64.const 0.032)
            )
          )
          (local.set $crB
            (f64.mul
              (f64.mul (f64.mul (call $sin (local.get $cricketPhaseB)) (local.get $pulse)) (local.get $cricketEnv))
              (f64.const 0.028)
            )
          )
          (local.set $sumL (f64.add (local.get $sumL) (f64.add (local.get $crA) (f64.mul (local.get $crB) (f64.const 0.35)))))
          (if (local.get $mono)
            (then
              (local.set $sumR (f64.add (local.get $sumR) (f64.add (local.get $crA) (f64.mul (local.get $crB) (f64.const 0.35)))))
            )
            (else
              (local.set $sumR (f64.add (local.get $sumR) (f64.add (local.get $crB) (f64.mul (local.get $crA) (f64.const 0.35)))))
            )
          )
        )
      )

      ;; 5. Axial Interior Hum
      (if (f64.gt (local.get $axialEnv) (f64.const 1e-5))
        (then
          (local.set $axialPhase1 (f64.add (local.get $axialPhase1) (local.get $axialInc1)))
          (if (f64.ge (local.get $axialPhase1) (f64.const 6.283185307179586))
            (then (local.set $axialPhase1 (f64.sub (local.get $axialPhase1) (f64.const 6.283185307179586))))
          )
          (local.set $axialPhase2 (f64.add (local.get $axialPhase2) (local.get $axialInc2)))
          (if (f64.ge (local.get $axialPhase2) (f64.const 6.283185307179586))
            (then (local.set $axialPhase2 (f64.sub (local.get $axialPhase2) (f64.const 6.283185307179586))))
          )
          (local.set $axialPhase3 (f64.add (local.get $axialPhase3) (local.get $axialInc3)))
          (if (f64.ge (local.get $axialPhase3) (f64.const 6.283185307179586))
            (then (local.set $axialPhase3 (f64.sub (local.get $axialPhase3) (f64.const 6.283185307179586))))
          )
          (local.set $hum
            (f64.mul
              (f64.mul
                (f64.add
                  (f64.add
                    (f64.mul (call $sin (local.get $axialPhase1)) (f64.const 0.55))
                    (f64.mul (call $sin (local.get $axialPhase2)) (f64.const 0.3))
                  )
                  (f64.mul (call $sin (local.get $axialPhase3)) (f64.const 0.15))
                )
                (local.get $axialEnv)
              )
              (f64.const 0.075)
            )
          )
          (local.set $sumL (f64.add (local.get $sumL) (local.get $hum)))
          (local.set $sumR (f64.add (local.get $sumR) (local.get $hum)))
        )
      )

      ;; Soft-limit + mono fold-down + peak tracking
      (local.set $finalL (call $softLimit (f64.mul (local.get $sumL) (local.get $outScale))))
      (local.set $finalR (call $softLimit (f64.mul (local.get $sumR) (local.get $outScale))))
      (if (local.get $mono)
        (then
          (local.set $finalL (f64.mul (f64.const 0.5) (f64.add (local.get $finalL) (local.get $finalR))))
          (local.set $finalR (local.get $finalL))
        )
      )

      (f32.store
        (i32.add (i32.const 2048) (i32.shl (local.get $i) (i32.const 2)))
        (f32.demote_f64 (local.get $finalL))
      )
      (f32.store
        (i32.add (i32.const 18432) (i32.shl (local.get $i) (i32.const 2)))
        (f32.demote_f64 (local.get $finalR))
      )

      (local.set $aL (f64.abs (local.get $finalL)))
      (local.set $aR (f64.abs (local.get $finalR)))
      (if (f64.gt (local.get $aL) (local.get $blockPeak))
        (then (local.set $blockPeak (local.get $aL)))
      )
      (if (f64.gt (local.get $aR) (local.get $blockPeak))
        (then (local.set $blockPeak (local.get $aR)))
      )

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $sampleLoop (i32.lt_s (local.get $i) (local.get $count)))
    )

    ;; Finalize once per processBlock: settle tiny zero-target tails + flush denormals
    (if (local.get $finalize)
      (then
        (if (i32.and (f64.eq (local.get $tCoastal) (f64.const 0.0)) (f64.lt (local.get $coastalEnv) (f64.const 1e-5)))
          (then (local.set $coastalEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tCanopy) (f64.const 0.0)) (f64.lt (local.get $canopyEnv) (f64.const 1e-5)))
          (then (local.set $canopyEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tAlpine) (f64.const 0.0)) (f64.lt (local.get $alpineEnv) (f64.const 1e-5)))
          (then (local.set $alpineEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tAvian) (f64.const 0.0)) (f64.lt (local.get $avianEnv) (f64.const 1e-5)))
          (then (local.set $avianEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tCricket) (f64.const 0.0)) (f64.lt (local.get $cricketEnv) (f64.const 1e-5)))
          (then (local.set $cricketEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tAxial) (f64.const 0.0)) (f64.lt (local.get $axialEnv) (f64.const 1e-5)))
          (then (local.set $axialEnv (f64.const 0.0)))
        )
        (if (i32.and (f64.eq (local.get $tOutScale) (f64.const 0.0)) (f64.lt (local.get $outScale) (f64.const 1e-5)))
          (then (local.set $outScale (f64.const 0.0)))
        )
        (local.set $surfLpL1 (call $flushDenorm (local.get $surfLpL1)))
        (local.set $surfLpL2 (call $flushDenorm (local.get $surfLpL2)))
        (local.set $surfLpR1 (call $flushDenorm (local.get $surfLpR1)))
        (local.set $surfLpR2 (call $flushDenorm (local.get $surfLpR2)))
        (local.set $canopyLowL (call $flushDenorm (local.get $canopyLowL)))
        (local.set $canopyBandL (call $flushDenorm (local.get $canopyBandL)))
        (local.set $canopyLowR (call $flushDenorm (local.get $canopyLowR)))
        (local.set $canopyBandR (call $flushDenorm (local.get $canopyBandR)))
        (local.set $alpineLowL (call $flushDenorm (local.get $alpineLowL)))
        (local.set $alpineBandL (call $flushDenorm (local.get $alpineBandL)))
        (local.set $alpineLowR (call $flushDenorm (local.get $alpineLowR)))
        (local.set $alpineBandR (call $flushDenorm (local.get $alpineBandR)))
      )
    )

    ;; Store updated state back to linear memory
    (i32.store (i32.const 12) (local.get $anyChirp))
    (f64.store (i32.const 80) (local.get $coastalEnv))
    (f64.store (i32.const 88) (local.get $canopyEnv))
    (f64.store (i32.const 96) (local.get $alpineEnv))
    (f64.store (i32.const 104) (local.get $avianEnv))
    (f64.store (i32.const 112) (local.get $cricketEnv))
    (f64.store (i32.const 120) (local.get $axialEnv))
    (f64.store (i32.const 128) (local.get $outScale))
    (f64.store (i32.const 136) (local.get $surfLpL1))
    (f64.store (i32.const 144) (local.get $surfLpL2))
    (f64.store (i32.const 152) (local.get $surfLpR1))
    (f64.store (i32.const 160) (local.get $surfLpR2))
    (f64.store (i32.const 168) (local.get $surfPhaseL))
    (f64.store (i32.const 176) (local.get $surfPhaseR))
    (f64.store (i32.const 184) (local.get $canopyLowL))
    (f64.store (i32.const 192) (local.get $canopyBandL))
    (f64.store (i32.const 200) (local.get $canopyLowR))
    (f64.store (i32.const 208) (local.get $canopyBandR))
    (f64.store (i32.const 216) (local.get $alpineLowL))
    (f64.store (i32.const 224) (local.get $alpineBandL))
    (f64.store (i32.const 232) (local.get $alpineLowR))
    (f64.store (i32.const 240) (local.get $alpineBandR))
    (f64.store (i32.const 248) (local.get $cricketPhaseA))
    (f64.store (i32.const 256) (local.get $cricketPhaseB))
    (f64.store (i32.const 264) (local.get $cricketModPhase))
    (f64.store (i32.const 272) (local.get $axialPhase1))
    (f64.store (i32.const 280) (local.get $axialPhase2))
    (f64.store (i32.const 288) (local.get $axialPhase3))
    (f64.store (i32.const 296) (local.get $blockPeak))
  )
)

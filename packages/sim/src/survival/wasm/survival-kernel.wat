;; Hand-written zero-import WAT/WASM kernel for sim/survival horizon & multi-entity stepping.
;; Memory layout (1 page = 65,536 bytes):
;;   0     .. 127   : stF64[16]  ([0]=hydration, [1]=nutrition, [2]=warmth, [3]=air, [4]=health,
;;                                [5]=ambientTempC, [6]=airDensity, [7]=wetness,
;;                                [8]=lastFallSpeedMps, [9]=lastFallDamage)
;;   128   .. 159   : stI32[8]   ([0]=active, [1]=sheltered, [2]=pressurized, [3]=needsRespawn,
;;                                [4]=hazardsMask, [5]=alertCode)
;;   160   .. 287   : inF64[16]  ([0]=altitudeM, [1]=airDensity, [2]=sunVisible, [3]=biomeHeatC,
;;                                [4]=precipCooling, [5]=windMps, [6]=breachProximity,
;;                                [7]=landingSpeedMps, [8]=fallDampingFactor)
;;   288   .. 319   : inI32[8]   ([0]=exerting, [1]=inWater, [2]=inFreshwater, [3]=sheltered,
;;                                [4]=pressurized, [5]=stalledPlate, [6]=crouchDrink)
;;   320   .. 511   : tuneF64[24] (tuning parameters [0..22])
;;   Batch SOA (max 512 entities, offsets base 1024, stride 4096 B per f64[512]):
;;   1024  : bHydration, 5120: bNutrition, 9216: bWarmth, 13312: bAir, 17408: bHealth, 21504: bWetness,
;;   25600 : bTempC,     29696: bAirDens,  33792: bAltM,  37888: bSunVis, 41984: bBiomeHeat,
;;   46080 : bPrecip,    50176: bWind,     54272: bBreach, 58368: bRawAirDens
;;   62464 .. 64511 : bInFlags[512] i32 (bit0..6 = inI32[0..6], bit7 = active, bit8 = needsRespawn)
;;   64512 .. 65535 : bOutMeta[512] i16? Use 16-bit packed (low byte = hazardsMask, high byte = alert|needsRespawn<<2|active<<3)
(module
  (memory (export "mem") 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  ;; Exact match for model.ts clamp(v, lo, hi): non-finite returns lo.
  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $lo)))
    )
    (f64.max (local.get $lo) (f64.min (local.get $hi) (local.get $v)))
  )

  (func $finiteOr (param $v f64) (param $fallback f64) (result f64)
    (select (local.get $v) (local.get $fallback) (call $isFinite (local.get $v)))
  )

  ;; Computes alert code (0=nominal, 1=advisory, 2=warning, 3=critical) from stF64/stI32/tuneF64.
  (func $computeAlert (export "computeAlertFromBuf") (result i32)
    (local $health f64)
    (local $minNeed f64)
    (local $haz i32)
    (local $crit f64)
    (local $warn f64)
    (local.set $health (call $clamp (f64.load (i32.const 32)) (f64.const 0.0) (f64.const 100.0)))
    (local.set $crit (f64.load (i32.const 496))) ;; tune[22] criticalThreshold
    (local.set $warn (f64.load (i32.const 488))) ;; tune[21] warningThreshold
    (if (i32.or (i32.ne (i32.load (i32.const 140)) (i32.const 0)) (f64.le (local.get $health) (local.get $crit)))
      (then (return (i32.const 3)))
    )
    (local.set $minNeed
      (f64.min
        (f64.min
          (call $clamp (f64.load (i32.const 0)) (f64.const 0.0) (f64.const 100.0))
          (call $clamp (f64.load (i32.const 8)) (f64.const 0.0) (f64.const 100.0))
        )
        (f64.min
          (call $clamp (f64.load (i32.const 16)) (f64.const 0.0) (f64.const 100.0))
          (call $clamp (f64.load (i32.const 24)) (f64.const 0.0) (f64.const 100.0))
        )
      )
    )
    (if (i32.or (f64.le (local.get $minNeed) (local.get $crit)) (f64.le (local.get $health) (local.get $warn)))
      (then (return (i32.const 3)))
    )
    (local.set $haz (i32.load (i32.const 144)))
    (if (i32.or (f64.le (local.get $minNeed) (local.get $warn)) (i32.ne (i32.and (local.get $haz) (i32.const 8)) (i32.const 0)))
      (then (return (i32.const 2)))
    )
    (if (i32.or
          (f64.le (local.get $minNeed) (f64.load (i32.const 480))) ;; tune[20] advisoryThreshold
          (i32.ne (i32.and (local.get $haz) (i32.const 20)) (i32.const 0)) ;; chilled(4) | overheated(16)
        )
      (then (return (i32.const 1)))
    )
    (i32.const 0)
  )

  ;; Single survival step in buffer [0..511], matching model.ts stepSurvivalState line for line.
  (func $stepOne (param $dtS f64)
    (local $dt f64)
    (local $altM f64)
    (local $sunVis f64)
    (local $biomeHeatC f64)
    (local $precipCool f64)
    (local $windMps f64)
    (local $breachProx f64)
    (local $effAirDens f64)
    (local $wetness f64)
    (local $precipTarget f64)
    (local $dryRate f64)
    (local $tempC f64)
    (local $sheltered i32)
    (local $pressurized i32)
    (local $hydration f64)
    (local $nutrition f64)
    (local $warmth f64)
    (local $air f64)
    (local $health f64)
    (local $exertFactor f64)
    (local $heatFactor f64)
    (local $coldThresh f64)
    (local $coldDrain f64)
    (local $warmRate f64)
    (local $hypoThresh f64)
    (local $thinAir i32)
    (local $dampedFall f64)
    (local $safeFall f64)
    (local $rawDmg f64)
    (local $dmg f64)
    (local $fallHit i32)
    (local $depleted i32)
    (local $haz i32)
    (local $warn f64)

    (if (i32.eqz (i32.load (i32.const 128))) (then (return)))
    (local.set $dt
      (if (result f64) (i32.and (call $isFinite (local.get $dtS)) (f64.gt (local.get $dtS) (f64.const 0.0)))
        (then (f64.min (f64.const 300.0) (local.get $dtS)))
        (else (f64.const 0.0))
      )
    )
    (local.set $altM (call $finiteOr (f64.load (i32.const 160)) (f64.const 0.0)))
    (local.set $sunVis (call $clamp (call $finiteOr (f64.load (i32.const 176)) (f64.const 1.0)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $biomeHeatC (call $clamp (call $finiteOr (f64.load (i32.const 184)) (f64.const 0.0)) (f64.const -50.0) (f64.const 50.0)))
    (local.set $precipCool (call $clamp (call $finiteOr (f64.load (i32.const 192)) (f64.const 0.0)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $windMps (f64.max (f64.const 0.0) (call $finiteOr (f64.load (i32.const 200)) (f64.const 0.0))))
    (local.set $breachProx (call $clamp (call $finiteOr (f64.load (i32.const 208)) (f64.const 0.0)) (f64.const 0.0) (f64.const 1.0)))
    (local.set $effAirDens
      (call $clamp
        (f64.mul
          (call $clamp (call $finiteOr (f64.load (i32.const 168)) (f64.const 1.0)) (f64.const 0.0) (f64.const 1.0))
          (f64.sub (f64.const 1.0) (f64.mul (local.get $breachProx) (f64.const 0.9)))
        )
        (f64.const 0.0) (f64.const 1.0)
      )
    )
    (f64.store (i32.const 48) (local.get $effAirDens))

    ;; Wetness
    (local.set $wetness (call $clamp (f64.load (i32.const 56)) (f64.const 0.0) (f64.const 1.0)))
    (if (i32.ne (i32.load (i32.const 292)) (i32.const 0)) ;; inWater
      (then (local.set $wetness (f64.const 1.0)))
      (else
        (local.set $precipTarget (f64.mul (local.get $precipCool) (f64.const 0.65)))
        (if (f64.lt (local.get $wetness) (local.get $precipTarget))
          (then (local.set $wetness (f64.min (local.get $precipTarget) (f64.add (local.get $wetness) (f64.mul (f64.const 0.08) (local.get $dt))))))
          (else
            (local.set $dryRate
              (if (result f64) (i32.ne (i32.load (i32.const 300)) (i32.const 0)) ;; in.sheltered
                (then (f64.const 0.08))
                (else (f64.add (f64.const 0.02) (f64.min (f64.const 0.03) (f64.mul (local.get $windMps) (f64.const 0.002)))))
              )
            )
            (local.set $wetness (f64.max (f64.const 0.0) (f64.sub (local.get $wetness) (f64.mul (local.get $dryRate) (local.get $dt)))))
          )
        )
      )
    )
    (f64.store (i32.const 56) (local.get $wetness))

    ;; Ambient temperature
    (local.set $tempC
      (f64.sub
        (f64.sub
          (f64.sub
            (f64.sub
              (f64.sub
                (f64.add (f64.load (i32.const 320)) (local.get $biomeHeatC)) ;; comfortTempC + biomeHeatC
                (f64.mul (f64.sub (f64.const 1.0) (local.get $sunVis)) (f64.load (i32.const 336))) ;; shadowChill
              )
              (if (result f64) (i32.ne (i32.load (i32.const 308)) (i32.const 0)) ;; stalledPlate
                (then (f64.mul (f64.load (i32.const 344)) (f64.sub (f64.const 1.0) (f64.mul (local.get $sunVis) (f64.const 0.5)))))
                (else (f64.const 0.0))
              )
            )
            (f64.mul (f64.max (f64.const 0.0) (local.get $altM)) (f64.load (i32.const 328))) ;; lapseChill
          )
          (f64.mul (local.get $precipCool) (f64.load (i32.const 360))) ;; precipDrop
        )
        (f64.mul
          (f64.mul (local.get $wetness) (f64.load (i32.const 352)))
          (f64.add (f64.const 1.0) (f64.min (f64.const 1.0) (f64.mul (local.get $windMps) (f64.const 0.08))))
        )
      )
    )
    (local.set $tempC (call $clamp (local.get $tempC) (f64.const -200.0) (f64.const 120.0)))
    (f64.store (i32.const 40) (local.get $tempC))

    (local.set $sheltered (i32.ne (i32.load (i32.const 300)) (i32.const 0)))
    (local.set $pressurized (i32.ne (i32.load (i32.const 304)) (i32.const 0)))
    (i32.store (i32.const 132) (local.get $sheltered))
    (i32.store (i32.const 136) (local.get $pressurized))
    (local.set $haz (i32.and (i32.load (i32.const 144)) (i32.const 191))) ;; preserve other bits except bit 6 (64)
    (if (local.get $sheltered) (then (local.set $haz (i32.or (local.get $haz) (i32.const 64)))))

    (local.set $health (f64.load (i32.const 32)))
    (if (i32.or (i32.ne (i32.load (i32.const 140)) (i32.const 0)) (f64.le (local.get $health) (f64.const 0.0)))
      (then
        (f64.store (i32.const 32) (f64.const 0.0))
        (i32.store (i32.const 140) (i32.const 1))
        (i32.store (i32.const 144) (i32.or (local.get $haz) (i32.const 128)))
        (i32.store (i32.const 148) (i32.const 3))
        (return)
      )
    )

    ;; Hydration & nutrition
    (local.set $exertFactor
      (select (f64.load (i32.const 400)) (f64.const 1.0) (i32.ne (i32.load (i32.const 288)) (i32.const 0)))
    )
    (local.set $heatFactor
      (select (f64.load (i32.const 392)) (f64.const 1.0) (f64.gt (local.get $tempC) (f64.load (i32.const 384))))
    )
    (local.set $hydration
      (call $clamp
        (f64.sub
          (f64.load (i32.const 0))
          (f64.mul (f64.mul (f64.mul (f64.load (i32.const 368)) (local.get $exertFactor)) (local.get $heatFactor)) (local.get $dt))
        )
        (f64.const 0.0) (f64.const 100.0)
      )
    )
    (local.set $nutrition
      (call $clamp
        (f64.sub
          (f64.load (i32.const 8))
          (f64.mul (f64.mul (f64.load (i32.const 376)) (local.get $exertFactor)) (local.get $dt))
        )
        (f64.const 0.0) (f64.const 100.0)
      )
    )
    (if (i32.and (i32.ne (i32.load (i32.const 296)) (i32.const 0))
          (i32.and (i32.ne (i32.load (i32.const 312)) (i32.const 0)) (f64.gt (local.get $dt) (f64.const 0.0))))
      (then
        (local.set $hydration (call $clamp (f64.add (local.get $hydration) (f64.mul (f64.const 25.0) (local.get $dt))) (f64.const 0.0) (f64.const 100.0)))
      )
    )
    (f64.store (i32.const 0) (local.get $hydration))
    (f64.store (i32.const 8) (local.get $nutrition))

    ;; Warmth
    (local.set $coldThresh (f64.load (i32.const 408)))
    (local.set $warmth (f64.load (i32.const 16)))
    (if (i32.or (local.get $sheltered) (local.get $pressurized))
      (then
        (local.set $warmth (call $clamp (f64.add (local.get $warmth) (f64.mul (f64.load (i32.const 448)) (local.get $dt))) (f64.const 0.0) (f64.const 100.0)))
      )
      (else
        (if (f64.lt (local.get $tempC) (local.get $coldThresh))
          (then
            (local.set $coldDrain (f64.min (f64.const 4.5) (f64.mul (f64.const 0.08) (f64.sub (local.get $coldThresh) (local.get $tempC)))))
            (local.set $warmth (call $clamp (f64.sub (local.get $warmth) (f64.mul (local.get $coldDrain) (local.get $dt))) (f64.const 0.0) (f64.const 100.0)))
          )
          (else
            (local.set $warmRate (f64.min (f64.const 3.5) (f64.add (f64.const 0.25) (f64.mul (f64.sub (local.get $tempC) (local.get $coldThresh)) (f64.const 0.12)))))
            (local.set $warmth (call $clamp (f64.add (local.get $warmth) (f64.mul (local.get $warmRate) (local.get $dt))) (f64.const 0.0) (f64.const 100.0)))
          )
        )
      )
    )
    (f64.store (i32.const 16) (local.get $warmth))

    ;; Hypoxia / air
    (local.set $hypoThresh
      (select
        (f64.load (i32.const 424))
        (f64.const 0.0)
        (i32.and (call $isFinite (f64.load (i32.const 424))) (f64.gt (f64.load (i32.const 424)) (f64.const 0.0)))
      )
    )
    (local.set $thinAir
      (i32.and
        (i32.and (f64.gt (local.get $hypoThresh) (f64.const 0.0)) (f64.lt (local.get $effAirDens) (local.get $hypoThresh)))
        (i32.and (i32.eqz (local.get $sheltered)) (i32.eqz (local.get $pressurized)))
      )
    )
    (if (local.get $thinAir)
      (then
        (local.set $air
          (call $clamp
            (f64.sub
              (f64.load (i32.const 24))
              (f64.mul
                (f64.mul
                  (call $clamp (f64.div (f64.sub (local.get $hypoThresh) (local.get $effAirDens)) (local.get $hypoThresh)) (f64.const 0.0) (f64.const 1.0))
                  (f64.load (i32.const 440))
                )
                (local.get $dt)
              )
            )
            (f64.const 0.0) (f64.const 100.0)
          )
        )
      )
      (else
        (local.set $air
          (call $clamp
            (f64.add (f64.load (i32.const 24)) (f64.mul (f64.load (i32.const 432)) (local.get $dt)))
            (f64.const 0.0) (f64.const 100.0)
          )
        )
      )
    )
    (f64.store (i32.const 24) (local.get $air))

    ;; Fall impact damage
    (local.set $dampedFall
      (f64.mul
        (f64.min (f64.const 1000000.0) (f64.max (f64.const 0.0) (call $finiteOr (f64.load (i32.const 216)) (f64.const 0.0))))
        (call $clamp (call $finiteOr (f64.load (i32.const 224)) (f64.const 1.0)) (f64.const 0.0) (f64.const 2.0))
      )
    )
    (f64.store (i32.const 64) (local.get $dampedFall))
    (local.set $safeFall (f64.load (i32.const 456)))
    (if (f64.gt (local.get $dampedFall) (local.get $safeFall))
      (then
        (local.set $rawDmg (f64.mul (f64.sub (local.get $dampedFall) (local.get $safeFall)) (f64.load (i32.const 464))))
        (local.set $dmg
          (if (result f64) (call $isFinite (local.get $rawDmg))
            (then (f64.max (f64.const 0.0) (local.get $rawDmg)))
            (else (f64.const 100.0))
          )
        )
        (f64.store (i32.const 72) (local.get $dmg))
        (local.set $health (call $clamp (f64.sub (local.get $health) (local.get $dmg)) (f64.const 0.0) (f64.const 100.0)))
        (local.set $fallHit (i32.const 1))
      )
      (else
        (f64.store (i32.const 72) (f64.const 0.0))
        (local.set $fallHit (i32.const 0))
      )
    )

    ;; Critical health drain or shelter recovery
    (local.set $depleted
      (i32.add
        (i32.add (f64.le (local.get $hydration) (f64.const 0.0)) (f64.le (local.get $nutrition) (f64.const 0.0)))
        (i32.add (f64.le (local.get $warmth) (f64.const 0.0)) (i32.mul (f64.le (local.get $air) (f64.const 0.0)) (i32.const 2)))
      )
    )
    (local.set $warn (f64.load (i32.const 488)))
    (if (i32.gt_s (local.get $depleted) (i32.const 0))
      (then
        (local.set $health
          (call $clamp
            (f64.sub (local.get $health) (f64.mul (f64.mul (f64.convert_i32_s (local.get $depleted)) (f64.load (i32.const 472))) (local.get $dt)))
            (f64.const 0.0) (f64.const 100.0)
          )
        )
      )
      (else
        (if (i32.and
              (i32.or (local.get $sheltered) (local.get $pressurized))
              (i32.and (f64.gt (local.get $hydration) (local.get $warn))
                (i32.and (f64.gt (local.get $nutrition) (local.get $warn)) (f64.gt (local.get $warmth) (local.get $warn)))))
          (then
            (local.set $health (call $clamp (f64.add (local.get $health) (f64.mul (f64.const 1.5) (local.get $dt))) (f64.const 0.0) (f64.const 100.0)))
          )
        )
      )
    )
    (f64.store (i32.const 32) (local.get $health))

    ;; Rebuild hazards bitmask (bits 0..7)
    (local.set $haz (i32.const 0))
    (if (f64.le (local.get $hydration) (local.get $warn)) (then (local.set $haz (i32.or (local.get $haz) (i32.const 1)))))
    (if (f64.le (local.get $nutrition) (local.get $warn)) (then (local.set $haz (i32.or (local.get $haz) (i32.const 2)))))
    (if (i32.or (f64.le (local.get $warmth) (local.get $warn)) (f64.lt (local.get $tempC) (local.get $coldThresh)))
      (then (local.set $haz (i32.or (local.get $haz) (i32.const 4))))
    )
    (if (i32.or (local.get $thinAir) (f64.le (local.get $air) (local.get $warn)))
      (then (local.set $haz (i32.or (local.get $haz) (i32.const 8))))
    )
    (if (f64.ge (local.get $tempC) (f64.load (i32.const 416))) (then (local.set $haz (i32.or (local.get $haz) (i32.const 16)))))
    (if (local.get $fallHit) (then (local.set $haz (i32.or (local.get $haz) (i32.const 32)))))
    (if (local.get $sheltered) (then (local.set $haz (i32.or (local.get $haz) (i32.const 64)))))
    (if (f64.le (local.get $health) (f64.const 0.0))
      (then
        (local.set $haz (i32.or (local.get $haz) (i32.const 128)))
        (i32.store (i32.const 140) (i32.const 1))
      )
    )
    (i32.store (i32.const 144) (local.get $haz))
    (i32.store (i32.const 148) (call $computeAlert))
  )

  ;; Multi-tick expedition horizon integration cleanly inside linear memory.
  (func (export "stepSurvivalHorizon") (param $ticks i32) (param $dtS f64)
    (local $i i32)
    (if (i32.le_s (local.get $ticks) (i32.const 0)) (then (return)))
    (local.set $i (i32.const 0))
    (loop $L
      (call $stepOne (local.get $dtS))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $ticks)))
    )
  )

  ;; Multi-entity SOA batch step (up to 512 entities per call).
  (func (export "stepSurvivalBatch") (param $count i32) (param $dtS f64)
    (local $i i32)
    (local $off8 i32)
    (local $off4 i32)
    (local $flags i32)
    (local $meta i32)
    (if (i32.le_s (local.get $count) (i32.const 0)) (then (return)))
    (if (i32.gt_s (local.get $count) (i32.const 512)) (then (local.set $count (i32.const 512))))
    (f64.store (i32.const 216) (f64.const 0.0)) ;; landingSpeedMps = 0 in batch mode
    (f64.store (i32.const 224) (f64.const 1.0)) ;; fallDampingFactor = 1
    (local.set $i (i32.const 0))
    (loop $L
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $flags (i32.load (i32.add (i32.const 62464) (local.get $off4))))
      (if (i32.ne (i32.and (local.get $flags) (i32.const 128)) (i32.const 0))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (i32.store (i32.const 128) (i32.const 1))
          (i32.store (i32.const 140) (i32.and (i32.shr_u (local.get $flags) (i32.const 8)) (i32.const 1)))
          (i32.store (i32.const 288) (i32.and (local.get $flags) (i32.const 1)))
          (i32.store (i32.const 292) (i32.and (i32.shr_u (local.get $flags) (i32.const 1)) (i32.const 1)))
          (i32.store (i32.const 296) (i32.and (i32.shr_u (local.get $flags) (i32.const 2)) (i32.const 1)))
          (i32.store (i32.const 300) (i32.and (i32.shr_u (local.get $flags) (i32.const 3)) (i32.const 1)))
          (i32.store (i32.const 304) (i32.and (i32.shr_u (local.get $flags) (i32.const 4)) (i32.const 1)))
          (i32.store (i32.const 308) (i32.and (i32.shr_u (local.get $flags) (i32.const 5)) (i32.const 1)))
          (i32.store (i32.const 312) (i32.and (i32.shr_u (local.get $flags) (i32.const 6)) (i32.const 1)))
          (f64.store (i32.const 0) (f64.load (i32.add (i32.const 1024) (local.get $off8))))
          (f64.store (i32.const 8) (f64.load (i32.add (i32.const 5120) (local.get $off8))))
          (f64.store (i32.const 16) (f64.load (i32.add (i32.const 9216) (local.get $off8))))
          (f64.store (i32.const 24) (f64.load (i32.add (i32.const 13312) (local.get $off8))))
          (f64.store (i32.const 32) (f64.load (i32.add (i32.const 17408) (local.get $off8))))
          (f64.store (i32.const 56) (f64.load (i32.add (i32.const 21504) (local.get $off8))))
          (f64.store (i32.const 160) (f64.load (i32.add (i32.const 33792) (local.get $off8))))
          (f64.store (i32.const 168) (f64.load (i32.add (i32.const 58368) (local.get $off8))))
          (f64.store (i32.const 176) (f64.load (i32.add (i32.const 37888) (local.get $off8))))
          (f64.store (i32.const 184) (f64.load (i32.add (i32.const 41984) (local.get $off8))))
          (f64.store (i32.const 192) (f64.load (i32.add (i32.const 46080) (local.get $off8))))
          (f64.store (i32.const 200) (f64.load (i32.add (i32.const 50176) (local.get $off8))))
          (f64.store (i32.const 208) (f64.load (i32.add (i32.const 54272) (local.get $off8))))
          (i32.store (i32.const 144) (i32.const 0))

          (call $stepOne (local.get $dtS))

          (f64.store (i32.add (i32.const 1024) (local.get $off8)) (f64.load (i32.const 0)))
          (f64.store (i32.add (i32.const 5120) (local.get $off8)) (f64.load (i32.const 8)))
          (f64.store (i32.add (i32.const 9216) (local.get $off8)) (f64.load (i32.const 16)))
          (f64.store (i32.add (i32.const 13312) (local.get $off8)) (f64.load (i32.const 24)))
          (f64.store (i32.add (i32.const 17408) (local.get $off8)) (f64.load (i32.const 32)))
          (f64.store (i32.add (i32.const 21504) (local.get $off8)) (f64.load (i32.const 56)))
          (f64.store (i32.add (i32.const 25600) (local.get $off8)) (f64.load (i32.const 40)))
          (f64.store (i32.add (i32.const 29696) (local.get $off8)) (f64.load (i32.const 48)))
          (local.set $meta
            (i32.or
              (i32.and (i32.load (i32.const 144)) (i32.const 255))
              (i32.or
                (i32.shl (i32.load (i32.const 148)) (i32.const 8))
                (i32.shl (i32.load (i32.const 140)) (i32.const 10))
              )
            )
          )
          (i32.store16 (i32.add (i32.const 64512) (i32.shl (local.get $i) (i32.const 1))) (local.get $meta))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $count)))
    )
  )
)

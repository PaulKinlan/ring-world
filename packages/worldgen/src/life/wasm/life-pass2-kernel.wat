;; Hand-written zero-import WebAssembly Pass-2 habitat scoring, counting radix sort,
;; same-cell collision filtering, and packed plant instance emission kernel
;; (`packages/worldgen/src/life/wasm/life-pass2-kernel.wat`, Refs #736, #2376).
;;
;; Bit-exact IEEE-754 f64 + xxHash32 parity with `packages/worldgen/src/life/placement/`:
;; - `sort_candidates(count)`: 8-pass non-recursive LSB counting radix sort on
;;   `(candRank, candSpecies, candCell)` inside WASM linear memory (`count <= 8192`).
;; - `eval_rim_scale`, `combine_base_no_terrace`, `eval_post_h`, `eval_dhds_upper`,
;;   `eval_final_accept`, `is_outside_gully_band`: bit-identical Pass-2 terrain, slope,
;;   material cover, moisture affinity, and upper-bound rejection math.
;; - `reset_cell_heads` + `is_blocked_and_emit`: linked-list spatial collision filter
;;   and direct `Float32Array` 8-float instance packing via xxHash32.
;; - Strictly <= 4,096 bytes for synchronous `new WebAssembly.Module`.
;;
;; Memory map (9 pages = 589,824 bytes):
;;   0..151       Config & Pass-2 state (f64 / i32 slots)
;;   1024..2047   HIST[256] (i32)
;;   2048..18431  CELL_HEAD[4096] (i32)
;;   18432..51199 SORT_TMP[8192] (i32)
;;   51200..83967 ORDER[8192] (i32)
;;   83968..116735 CAND_RANK[8192] (u32)
;;   116736..149503 CAND_SP[8192] (i32)
;;   149504..165887 CAND_CELL[8192] (u16)
;;   165888..198655 CAND_NEXT[8192] (i32)
;;   198656..231423 CAND_DS[8192] (f32)
;;   231424..264191 CAND_DU[8192] (f32)
;;   264192..395263 OUT_INSTANCES[4096 * 8] (f32)
;;   395264..526335 BATCH_IN[2048 * 8] (f64)
;;   526336..542719 BATCH_OUT[2048] (f64)

(module
  (memory (export "mem") 9 9)

  ;; ---- Config / state offsets ----
  ;; 0: builderSeaOffset (f64)   8: waterLevelM (f64)      16: foundationBandM (f64)
  ;; 24: mcSnow (f64)           32: mcRock (f64)           40: mcSand (f64)          48: mcGrass (f64)
  ;; 56: altMinM (f64)          64: altMaxM (f64)          72: altEdgeM (f64)        80: waterAffinity (f64)
  ;; 88: slopeMaxRise (f64)     96: slopeMaxRise085 (f64)  104: baseCovAfterH (f64)  112: baseProbAfterH (f64)
  ;; 120: snowLineM (f64)       128: bestMatForH (f64)     136: dhds (f64)
  ;; 144: allowedMask (i32)     148: acceptedCount (i32)

  ;; ---- Arithmetic & xxHash32 helpers ----

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $x) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.gt (local.get $x) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $x)
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
        (f64.const 0.0)
        (f64.const 1.0)
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  (func $one_minus_smooth (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (f64.sub (f64.const 1.0) (call $smoothstep (local.get $e0) (local.get $e1) (local.get $x)))
  )

  (func $max_mat (param $mask i32) (param $h f64) (param $snowLine f64) (result f64)
    (local $best f64) (local $mc f64)
    (if (i32.and (f64.ge (local.get $h) (local.get $snowLine)) (i32.and (local.get $mask) (i32.const 1)))
      (then
        (local.set $mc (f64.load (i32.const 24)))
        (if (f64.gt (local.get $mc) (local.get $best)) (then (local.set $best (local.get $mc))))
      )
    )
    (if (i32.and (local.get $mask) (i32.const 2))
      (then
        (local.set $mc (f64.load (i32.const 32)))
        (if (f64.gt (local.get $mc) (local.get $best)) (then (local.set $best (local.get $mc))))
      )
    )
    (if (f64.lt (local.get $h) (f64.const 700.0))
      (then
        (if (i32.and (f64.le (local.get $h) (f64.const 18.0)) (i32.and (local.get $mask) (i32.const 4)))
          (then
            (local.set $mc (f64.load (i32.const 40)))
            (if (f64.gt (local.get $mc) (local.get $best)) (then (local.set $best (local.get $mc))))
          )
        )
        (if (i32.and (local.get $mask) (i32.const 8))
          (then
            (local.set $mc (f64.load (i32.const 48)))
            (if (f64.gt (local.get $mc) (local.get $best)) (then (local.set $best (local.get $mc))))
          )
        )
      )
    )
    (local.get $best)
  )

  (func $lane (param $h i32) (param $v i32) (result i32)
    (i32.mul
      (i32.rotl
        (i32.add (local.get $h) (i32.mul (local.get $v) (i32.const 0xc2b2ae3d)))
        (i32.const 17)
      )
      (i32.const 0x27d4eb2f)
    )
  )

  (func $hash2 (param $seed i32) (param $x i32) (param $y i32) (result i32)
    (local $h i32)
    (local.set $h (i32.add (i32.add (local.get $seed) (i32.const 0x165667b1)) (i32.const 8)))
    (local.set $h (call $lane (local.get $h) (local.get $x)))
    (local.set $h (call $lane (local.get $h) (local.get $y)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0x85ebca77)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))))
    (local.set $h (i32.mul (local.get $h) (i32.const 0xc2b2ae3d)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
  )

  (func $is_non_finite (param $v f64) (result i32)
    (i32.or
      (f64.ne (local.get $v) (local.get $v))
      (f64.eq (f64.abs (local.get $v)) (f64.const inf))
    )
  )

  ;; ---- Configuration setters ----

  (func (export "set_ring_params")
    (param $builderSeaOffset f64) (param $waterLevelM f64) (param $foundationBandM f64)
    (param $mcSnow f64) (param $mcRock f64) (param $mcSand f64) (param $mcGrass f64)
    (f64.store (i32.const 0) (local.get $builderSeaOffset))
    (f64.store (i32.const 8) (local.get $waterLevelM))
    (f64.store (i32.const 16) (local.get $foundationBandM))
    (f64.store (i32.const 24) (local.get $mcSnow))
    (f64.store (i32.const 32) (local.get $mcRock))
    (f64.store (i32.const 40) (local.get $mcSand))
    (f64.store (i32.const 48) (local.get $mcGrass))
  )

  (func (export "set_species_params")
    (param $altMinM f64) (param $altMaxM f64) (param $altEdgeM f64)
    (param $waterAffinity f64) (param $slopeMaxRise f64) (param $allowedMask i32)
    (f64.store (i32.const 56) (local.get $altMinM))
    (f64.store (i32.const 64) (local.get $altMaxM))
    (f64.store (i32.const 72) (local.get $altEdgeM))
    (f64.store (i32.const 80) (local.get $waterAffinity))
    (f64.store (i32.const 88) (local.get $slopeMaxRise))
    (f64.store (i32.const 96) (f64.mul (local.get $slopeMaxRise) (f64.const 0.85)))
    (i32.store (i32.const 144) (local.get $allowedMask))
  )

  ;; ---- Shared terrain/species helpers ----

  (func $eval_alt_aff (param $h f64) (result f64)
    (local $altEdge f64) (local $altMin f64) (local $altMax f64)
    (local $spAltFade f64) (local $lowEnd f64) (local $highStart f64)
    (local $wetness f64) (local $affDiff f64) (local $affMatch f64)
    (local $z f64) (local $one f64)
    (local.set $one (f64.const 1.0))
    (local.set $spAltFade (local.get $one))
    (local.set $altEdge (f64.load (i32.const 72)))
    (if (f64.gt (local.get $altEdge) (local.get $z))
      (then
        (local.set $altMin (f64.load (i32.const 56)))
        (local.set $altMax (f64.load (i32.const 64)))
        (local.set $lowEnd (f64.add (local.get $altMin) (local.get $altEdge)))
        (local.set $highStart (f64.sub (local.get $altMax) (local.get $altEdge)))
        (if (i32.or (f64.lt (local.get $h) (local.get $lowEnd)) (f64.gt (local.get $h) (local.get $highStart)))
          (then
            (local.set $spAltFade
              (f64.mul
                (if (result f64) (f64.lt (local.get $h) (local.get $lowEnd))
                  (then (call $smoothstep (local.get $altMin) (local.get $lowEnd) (local.get $h)))
                  (else (local.get $one))
                )
                (if (result f64) (f64.gt (local.get $h) (local.get $highStart))
                  (then (call $one_minus_smooth (local.get $highStart) (local.get $altMax) (local.get $h)))
                  (else (local.get $one))
                )
              )
            )
          )
        )
      )
    )
    (local.set $wetness
      (f64.sub
        (if (result f64) (f64.lt (local.get $h) (f64.const 60.0))
          (then (f64.mul (call $one_minus_smooth (local.get $z) (f64.const 60.0) (local.get $h)) (f64.const 0.9)))
          (else (local.get $z))
        )
        (if (result f64) (f64.gt (local.get $h) (f64.const 350.0))
          (then (f64.mul (call $smoothstep (f64.const 350.0) (f64.const 1400.0) (local.get $h)) (f64.const 0.85)))
          (else (local.get $z))
        )
      )
    )
    (local.set $affDiff (f64.sub (local.get $wetness) (f64.load (i32.const 80))))
    (local.set $affMatch
      (call $clamp (f64.sub (local.get $one) (f64.mul (f64.abs (local.get $affDiff)) (f64.const 0.5))) (local.get $z) (local.get $one))
    )
    (f64.mul (local.get $spAltFade) (f64.add (f64.const 0.65) (f64.mul (f64.const 0.55) (local.get $affMatch))))
  )

  (func $classify_mat_factor (param $h f64) (param $slope f64) (param $uAbs f64) (param $surfaceM f64) (result f64)
    (local $foundBand f64) (local $snowLine f64) (local $matBit i32) (local $matFactor f64)
    (if (call $is_non_finite (local.get $h)) (then (return (f64.const 0.0))))
    (if (i32.or (f64.le (local.get $h) (f64.load (i32.const 8))) (f64.lt (local.get $h) (local.get $surfaceM)))
      (then (return (f64.const 0.0)))
    )
    (if (call $is_non_finite (local.get $slope))
      (then
        (local.set $matBit (i32.const 2))
        (local.set $matFactor (f64.load (i32.const 32)))
      )
      (else
        (local.set $foundBand (f64.load (i32.const 16)))
        (if (i32.and
              (i32.and (f64.gt (local.get $foundBand) (f64.const 0.0)) (f64.le (local.get $h) (local.get $foundBand)))
              (i32.or (f64.lt (local.get $slope) (f64.const 0.05)) (f64.gt (local.get $slope) (f64.const 1.4)))
            )
          (then (return (f64.const 0.0)))
        )
        (local.set $snowLine
          (if (result f64) (call $is_non_finite (local.get $uAbs))
            (then
              (if (result f64) (f64.eq (local.get $uAbs) (f64.const inf))
                (then (f64.const 650.0))
                (else (f64.const 1100.0))
              )
            )
            (else
              (f64.sub (f64.const 1100.0) (f64.mul (f64.const 450.0) (call $smoothstep (f64.const 0.75) (f64.const 1.0) (local.get $uAbs))))
            )
          )
        )
        (if (i32.and (f64.ge (local.get $h) (local.get $snowLine)) (f64.lt (local.get $slope) (f64.const 1.15)))
          (then
            (local.set $matBit (i32.const 1))
            (local.set $matFactor (f64.load (i32.const 24)))
          )
          (else
            (if (i32.or (f64.ge (local.get $slope) (f64.const 0.55)) (f64.ge (local.get $h) (f64.const 700.0)))
              (then
                (local.set $matBit (i32.const 2))
                (local.set $matFactor (f64.load (i32.const 32)))
              )
              (else
                (if (i32.and (f64.le (local.get $h) (f64.const 18.0)) (f64.lt (local.get $slope) (f64.const 0.35)))
                  (then
                    (local.set $matBit (i32.const 4))
                    (local.set $matFactor (f64.load (i32.const 40)))
                  )
                  (else
                    (local.set $matBit (i32.const 8))
                    (local.set $matFactor (f64.load (i32.const 48)))
                  )
                )
              )
            )
          )
        )
      )
    )
    (if (i32.eqz (i32.and (i32.load (i32.const 144)) (local.get $matBit))) (then (return (f64.const 0.0))))
    (local.get $matFactor)
  )

  ;; ---- Gully stencil band fast check ----

  (func (export "is_outside_gully_band")
    (param $lx f64) (param $ly f64) (param $negEy f64) (param $ex f64)
    (param $gullySeed i32) (param $bandHalfM f64)
    (result i32)
    (local $c f64) (local $line f64) (local $h i32) (local $jitter f64) (local $off f64)
    (local.set $c (f64.add (f64.mul (local.get $lx) (local.get $negEy)) (f64.mul (local.get $ly) (local.get $ex))))
    (local.set $line (f64.floor (f64.div (local.get $c) (f64.const 160.0))))
    (local.set $h (call $hash2 (local.get $gullySeed) (i32.trunc_sat_f64_s (local.get $line)) (i32.const 7)))
    (local.set $jitter
      (f64.mul
        (f64.sub
          (f64.mul (f64.convert_i32_u (local.get $h)) (f64.const 2.3283064365386963e-10))
          (f64.const 0.5)
        )
        (f64.const 0.4)
      )
    )
    (local.set $off
      (f64.sub
        (local.get $c)
        (f64.mul (f64.add (f64.add (local.get $line) (f64.const 0.5)) (local.get $jitter)) (f64.const 160.0))
      )
    )
    (f64.ge (f64.abs (local.get $off)) (local.get $bandHalfM))
  )

  ;; ---- Pass 2 habitat / slope / material acceptance stages ----

  (func (export "eval_post_h")
    (param $h f64) (param $uAbs f64) (param $uAccept f64) (param $preWeight f64) (param $preCover f64)
    (result i32)
    (local $covAlt f64) (local $shore f64) (local $snowLine f64) (local $bestMat f64)
    (local $baseCov f64) (local $baseProb f64) (local $covProd f64)

    (local.set $covAlt
      (if (result f64) (f64.le (local.get $h) (f64.const 1400.0))
        (then (f64.const 1.0))
        (else (call $one_minus_smooth (f64.const 1400.0) (f64.const 2100.0) (local.get $h)))
      )
    )
    (if (f64.le (local.get $covAlt) (f64.const 0.0)) (then (return (i32.const 0))))

    (local.set $shore
      (if (result f64) (f64.ge (local.get $h) (f64.const 6.0))
        (then (f64.const 1.0))
        (else (f64.add (f64.const 0.55) (f64.mul (f64.const 0.45) (call $smoothstep (f64.const 0.0) (f64.const 6.0) (local.get $h)))))
      )
    )

    (local.set $snowLine (f64.const 1100.0))
    (if (i32.and (f64.ge (local.get $h) (f64.const 650.0)) (f64.gt (local.get $uAbs) (f64.const 0.75)))
      (then
        (local.set $snowLine
          (f64.sub (f64.const 1100.0) (f64.mul (f64.const 450.0) (call $smoothstep (f64.const 0.75) (f64.const 1.0) (local.get $uAbs))))
        )
      )
    )

    (local.set $bestMat (call $max_mat (i32.load (i32.const 144)) (local.get $h) (local.get $snowLine)))
    (if (f64.le (local.get $bestMat) (f64.const 0.0)) (then (return (i32.const 0))))

    (local.set $baseCov (f64.mul (f64.mul (local.get $preCover) (local.get $covAlt)) (local.get $shore)))
    (local.set $baseProb (f64.mul (local.get $preWeight) (call $eval_alt_aff (local.get $h))))
    (local.set $covProd (f64.mul (local.get $baseCov) (local.get $bestMat)))
    (if (f64.gt (local.get $covProd) (f64.const 1.0)) (then (local.set $covProd (f64.const 1.0))))
    (if (f64.ge (local.get $uAccept) (f64.mul (local.get $baseProb) (local.get $covProd)))
      (then (return (i32.const 0)))
    )

    (f64.store (i32.const 104) (local.get $baseCov))
    (f64.store (i32.const 112) (local.get $baseProb))
    (f64.store (i32.const 120) (local.get $snowLine))
    (f64.store (i32.const 128) (local.get $bestMat))
    (i32.const 1)
  )

  (func (export "eval_dhds_upper")
    (param $hPlusS f64) (param $hMinusS f64) (param $h f64) (param $uAccept f64)
    (result i32)
    (local $dhds f64) (local $absDhds f64) (local $slopeMax f64) (local $slope085 f64)
    (local $covUB f64) (local $spUB f64) (local $matUB f64) (local $allowed i32) (local $covProd f64)
    (local $z f64) (local $half f64) (local $one f64)

    (local.set $half (f64.const 0.5))
    (local.set $one (f64.const 1.0))
    (local.set $dhds (f64.mul (f64.sub (local.get $hPlusS) (local.get $hMinusS)) (local.get $half)))
    (local.set $absDhds (f64.abs (local.get $dhds)))
    (local.set $slopeMax (f64.load (i32.const 88)))
    (if (f64.gt (local.get $absDhds) (local.get $slopeMax)) (then (return (i32.const 0))))

    (if (i32.or (f64.gt (local.get $absDhds) (f64.const 0.35)) (f64.gt (local.get $slopeMax) (local.get $z)))
      (then
        (local.set $slope085 (f64.load (i32.const 96)))
        (local.set $covUB
          (if (result f64) (f64.le (local.get $absDhds) (f64.const 0.45))
            (then (local.get $one))
            (else (call $one_minus_smooth (f64.const 0.45) (f64.const 1.15) (local.get $absDhds)))
          )
        )
        (local.set $spUB
          (if (result f64) (f64.le (local.get $absDhds) (local.get $slope085))
            (then (local.get $one))
            (else (call $one_minus_smooth (local.get $slope085) (local.get $slopeMax) (local.get $absDhds)))
          )
        )
        (local.set $matUB (f64.load (i32.const 128)))
        (local.set $allowed (i32.load (i32.const 144)))
        (if (f64.ge (local.get $absDhds) (f64.const 0.55))
          (then
            (local.set $matUB (call $max_mat (i32.and (local.get $allowed) (i32.const 3)) (local.get $h) (f64.load (i32.const 120))))
          )
          (else
            (if (i32.and
                  (i32.and (f64.ge (local.get $absDhds) (f64.const 0.35)) (f64.le (local.get $h) (f64.const 18.0)))
                  (f64.eq (local.get $matUB) (f64.load (i32.const 40)))
                )
              (then
                (local.set $matUB (call $max_mat (i32.and (local.get $allowed) (i32.const 10)) (local.get $h) (f64.const 1e9)))
              )
            )
          )
        )
        (local.set $covProd (f64.mul (f64.mul (f64.load (i32.const 104)) (local.get $matUB)) (local.get $covUB)))
        (if (f64.gt (local.get $covProd) (local.get $one)) (then (local.set $covProd (local.get $one))))
        (if (f64.ge (local.get $uAccept) (f64.mul (f64.mul (f64.load (i32.const 112)) (local.get $covProd)) (local.get $spUB)))
          (then (return (i32.const 0)))
        )
      )
    )
    (f64.store (i32.const 136) (local.get $dhds))
    (f64.store (i32.const 152)
      (f64.max (local.get $z)
        (f64.sub (local.get $h) (f64.mul (f64.add (local.get $hPlusS) (local.get $hMinusS)) (local.get $half)))
      )
    )
    (i32.const 1)
  )

  (func (export "eval_final_accept")
    (param $hPlusU f64) (param $hMinusU f64) (param $h f64) (param $uAbs f64) (param $uAccept f64) (param $surfaceM f64)
    (result f64)
    (local $dhds f64) (local $dhdu f64) (local $slope f64) (local $slopeMax f64) (local $slope085 f64)
    (local $matFactor f64) (local $covSlope f64) (local $cover f64) (local $spFade f64)
    (local $z f64) (local $half f64) (local $one f64)

    (local.set $half (f64.const 0.5))
    (local.set $one (f64.const 1.0))
    (local.set $dhds (f64.load (i32.const 136)))
    (local.set $dhdu (f64.mul (f64.sub (local.get $hPlusU) (local.get $hMinusU)) (local.get $half)))
    (local.set $slope
      (f64.sqrt (f64.add (f64.mul (local.get $dhds) (local.get $dhds)) (f64.mul (local.get $dhdu) (local.get $dhdu))))
    )
    (local.set $slopeMax (f64.load (i32.const 88)))
    (if (f64.gt (local.get $slope) (local.get $slopeMax)) (then (return (f64.const -1.0))))

    (local.set $matFactor (call $classify_mat_factor (local.get $h) (local.get $slope) (local.get $uAbs) (local.get $surfaceM)))
    (if (f64.le (local.get $matFactor) (local.get $z)) (then (return (f64.const -1.0))))

    (local.set $covSlope
      (if (result f64) (f64.le (local.get $slope) (f64.const 0.45))
        (then (local.get $one))
        (else (call $one_minus_smooth (f64.const 0.45) (f64.const 1.15) (local.get $slope)))
      )
    )
    (local.set $cover
      (call $clamp
        (f64.mul (f64.mul (f64.load (i32.const 104)) (local.get $matFactor)) (local.get $covSlope))
        (local.get $z)
        (local.get $one)
      )
    )
    (if (f64.le (local.get $cover) (local.get $z)) (then (return (f64.const -1.0))))

    (local.set $slope085 (f64.load (i32.const 96)))
    (local.set $spFade
      (if (result f64) (f64.le (local.get $slope) (local.get $slope085))
        (then (local.get $one))
        (else (call $one_minus_smooth (local.get $slope085) (local.get $slopeMax) (local.get $slope)))
      )
    )
    (if (f64.ge (local.get $uAccept) (f64.mul (f64.mul (f64.load (i32.const 112)) (local.get $cover)) (local.get $spFade)))
      (then (return (f64.const -1.0)))
    )
    (f64.sub (local.get $h)
      (f64.min
        (f64.min (f64.const 0.75)
          (f64.add
            (f64.min (f64.const 0.45) (f64.max (local.get $z) (f64.mul (f64.sub (local.get $slope) (f64.const 0.15)) (f64.const 0.45))))
            (f64.min (f64.const 0.55) (f64.max (local.get $z)
              (f64.mul
                (f64.sub
                  (f64.mul
                    (f64.add
                      (f64.load (i32.const 152))
                      (f64.max (local.get $z) (f64.sub (local.get $h) (f64.mul (f64.add (local.get $hPlusU) (local.get $hMinusU)) (local.get $half)))))
                    (local.get $half))
                  (f64.const 0.05))
                (f64.const 0.85))))
          )
        )
        (f64.max (local.get $z) (f64.mul (f64.sub (local.get $h) (f64.load (i32.const 8))) (local.get $half)))
      )
    )
  )

  ;; Batch species habitat suitability & density evaluator across up to 2,048 cells per call.
  ;; BATCH_IN[395264] stride 8 f64: (h, slope, uAbs, provWeight, provCover, coverNoiseFactor, clumpFactor, surfaceM)
  ;; Writes expected trees/m^2 to BATCH_OUT[526336] (f64[count]).
  (func (export "eval_species_habitat_batch") (param $count i32) (param $densityPerM2 f64)
    (local $i i32) (local $inOff i32) (local $outOff i32)
    (local $h f64) (local $slope f64) (local $uAbs f64) (local $provW f64)
    (local $provC f64) (local $covN f64) (local $clump f64) (local $surfM f64)
    (local $altMin f64) (local $altMax f64) (local $slopeMax f64) (local $slope085 f64)
    (local $matFactor f64) (local $cov f64) (local $spSlope f64) (local $val f64)

    (local.set $altMin (f64.load (i32.const 56)))
    (local.set $altMax (f64.load (i32.const 64)))
    (local.set $slopeMax (f64.load (i32.const 88)))
    (local.set $slope085 (f64.load (i32.const 96)))

    (loop $lp
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (local.set $inOff (i32.add (i32.const 395264) (i32.shl (local.get $i) (i32.const 6))))
          (local.set $outOff (i32.add (i32.const 526336) (i32.shl (local.get $i) (i32.const 3))))
          (local.set $h (f64.load (local.get $inOff)))
          (local.set $slope (f64.load offset=8 (local.get $inOff)))
          (local.set $val (f64.const 0.0))
          (block $done
            (br_if $done (f64.lt (local.get $h) (local.get $altMin)))
            (br_if $done (f64.gt (local.get $h) (local.get $altMax)))
            (br_if $done (f64.gt (local.get $slope) (local.get $slopeMax)))
            (local.set $provW (f64.load offset=24 (local.get $inOff)))
            (local.set $provC (f64.load offset=32 (local.get $inOff)))
            (br_if $done (i32.or (f64.le (local.get $provW) (f64.const 0.0)) (f64.le (local.get $provC) (f64.const 0.0))))
            (local.set $uAbs (f64.load offset=16 (local.get $inOff)))
            (local.set $surfM (f64.load offset=56 (local.get $inOff)))
            (local.set $matFactor (call $classify_mat_factor (local.get $h) (local.get $slope) (local.get $uAbs) (local.get $surfM)))
            (br_if $done (f64.le (local.get $matFactor) (f64.const 0.0)))
            (local.set $covN (f64.load offset=40 (local.get $inOff)))
            (local.set $clump (f64.load offset=48 (local.get $inOff)))
            (local.set $cov
              (call $clamp
                (f64.mul
                  (f64.mul
                    (f64.mul
                      (f64.mul (f64.mul (local.get $provC) (local.get $matFactor)) (call $one_minus_smooth (f64.const 0.45) (f64.const 1.15) (local.get $slope)))
                      (call $one_minus_smooth (f64.const 1400.0) (f64.const 2100.0) (local.get $h))
                    )
                    (f64.add (f64.const 0.55) (f64.mul (f64.const 0.45) (call $smoothstep (f64.const 0.0) (f64.const 6.0) (local.get $h))))
                  )
                  (local.get $covN)
                )
                (f64.const 0.0)
                (f64.const 1.0)
              )
            )
            (br_if $done (f64.le (local.get $cov) (f64.const 0.0)))
            (local.set $spSlope (call $one_minus_smooth (local.get $slope085) (local.get $slopeMax) (local.get $slope)))
            (local.set $val
              (f64.mul
                (f64.mul
                  (f64.mul
                    (f64.mul
                      (f64.mul (local.get $densityPerM2) (local.get $provW))
                      (local.get $cov)
                    )
                    (local.get $spSlope)
                  )
                  (call $eval_alt_aff (local.get $h))
                )
                (local.get $clump)
              )
            )
          )
          (f64.store (local.get $outOff) (local.get $val))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp)
        )
      )
    )
  )

  ;; ---- Radix sort & same-cell instance emission ----

  (func $radix_pass
    (param $srcOrd i32) (param $dstOrd i32) (param $keysPtr i32)
    (param $shift i32) (param $mask i32) (param $buckets i32) (param $isU16 i32) (param $count i32)
    (local $i i32) (local $idx i32) (local $b i32) (local $sum i32) (local $c i32) (local $hp i32)
    ;; Zero HIST[0..buckets-1]
    (memory.fill (i32.const 1024) (i32.const 0) (i32.shl (local.get $buckets) (i32.const 2)))
    ;; Histogram
    (local.set $i (i32.const 0))
    (loop $lp_hist
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (local.set $idx (i32.load (i32.add (local.get $srcOrd) (i32.shl (local.get $i) (i32.const 2)))))
          (local.set $b
            (if (result i32) (local.get $isU16)
              (then (i32.load16_u (i32.add (local.get $keysPtr) (i32.shl (local.get $idx) (i32.const 1)))))
              (else (i32.load (i32.add (local.get $keysPtr) (i32.shl (local.get $idx) (i32.const 2)))))
            )
          )
          (local.set $hp (i32.shl (i32.and (i32.shr_u (local.get $b) (local.get $shift)) (local.get $mask)) (i32.const 2)))
          (i32.store offset=1024 (local.get $hp) (i32.add (i32.load offset=1024 (local.get $hp)) (i32.const 1)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp_hist)
        )
      )
    )
    ;; Prefix sums
    (local.set $i (i32.const 0))
    (local.set $sum (i32.const 0))
    (loop $lp_pref
      (if (i32.lt_u (local.get $i) (local.get $buckets))
        (then
          (local.set $hp (i32.shl (local.get $i) (i32.const 2)))
          (local.set $c (i32.load offset=1024 (local.get $hp)))
          (i32.store offset=1024 (local.get $hp) (local.get $sum))
          (local.set $sum (i32.add (local.get $sum) (local.get $c)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp_pref)
        )
      )
    )
    ;; Scatter
    (local.set $i (i32.const 0))
    (loop $lp_scat
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (local.set $idx (i32.load (i32.add (local.get $srcOrd) (i32.shl (local.get $i) (i32.const 2)))))
          (local.set $b
            (if (result i32) (local.get $isU16)
              (then (i32.load16_u (i32.add (local.get $keysPtr) (i32.shl (local.get $idx) (i32.const 1)))))
              (else (i32.load (i32.add (local.get $keysPtr) (i32.shl (local.get $idx) (i32.const 2)))))
            )
          )
          (local.set $hp (i32.shl (i32.and (i32.shr_u (local.get $b) (local.get $shift)) (local.get $mask)) (i32.const 2)))
          (local.set $c (i32.load offset=1024 (local.get $hp)))
          (i32.store offset=1024 (local.get $hp) (i32.add (local.get $c) (i32.const 1)))
          (i32.store (i32.add (local.get $dstOrd) (i32.shl (local.get $c) (i32.const 2))) (local.get $idx))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp_scat)
        )
      )
    )
  )

  (func (export "sort_candidates") (param $count i32)
    (local $i i32)
    ;; Initialize ORDER[i] = i
    (loop $lp_init
      (if (i32.lt_u (local.get $i) (local.get $count))
        (then
          (i32.store offset=51200 (i32.shl (local.get $i) (i32.const 2)) (local.get $i))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lp_init)
        )
      )
    )
    (if (i32.le_s (local.get $count) (i32.const 1)) (then (return)))
    ;; 8 stable LSB passes: cell(0..5, 6..11), species(0..7, 8..15), rank(0..7, 8..15, 16..23, 24..31)
    (call $radix_pass (i32.const 51200) (i32.const 18432) (i32.const 149504) (i32.const 0)  (i32.const 0x3f) (i32.const 64)  (i32.const 1) (local.get $count))
    (call $radix_pass (i32.const 18432) (i32.const 51200) (i32.const 149504) (i32.const 6)  (i32.const 0x3f) (i32.const 64)  (i32.const 1) (local.get $count))
    (call $radix_pass (i32.const 51200) (i32.const 18432) (i32.const 116736) (i32.const 0)  (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
    (call $radix_pass (i32.const 18432) (i32.const 51200) (i32.const 116736) (i32.const 8)  (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
    (call $radix_pass (i32.const 51200) (i32.const 18432) (i32.const 83968)  (i32.const 0)  (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
    (call $radix_pass (i32.const 18432) (i32.const 51200) (i32.const 83968)  (i32.const 8)  (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
    (call $radix_pass (i32.const 51200) (i32.const 18432) (i32.const 83968)  (i32.const 16) (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
    (call $radix_pass (i32.const 18432) (i32.const 51200) (i32.const 83968)  (i32.const 24) (i32.const 0xff) (i32.const 256) (i32.const 0) (local.get $count))
  )

  (func (export "reset_cell_heads")
    (memory.fill (i32.const 2048) (i32.const 0xff) (i32.const 16384))
    (i32.store (i32.const 148) (i32.const 0))
  )

  (func (export "is_blocked_in_cell") (param $cellIdx i32) (param $ds f64) (param $du f64) (result i32)
    (local $existing i32) (local $exOff i32) (local $dds f64) (local $ddu f64)
    (local.set $existing (i32.load offset=2048 (i32.shl (local.get $cellIdx) (i32.const 2))))
    (loop $lp
      (if (i32.ne (local.get $existing) (i32.const -1))
        (then
          (local.set $exOff (i32.shl (local.get $existing) (i32.const 2)))
          (local.set $dds (f64.sub (local.get $ds) (f64.promote_f32 (f32.load offset=198656 (local.get $exOff)))))
          (local.set $ddu (f64.sub (local.get $du) (f64.promote_f32 (f32.load offset=231424 (local.get $exOff)))))
          (if (f64.lt (f64.add (f64.mul (local.get $dds) (local.get $dds)) (f64.mul (local.get $ddu) (local.get $ddu))) (f64.const 0.25))
            (then (return (i32.const 1)))
          )
          (local.set $existing (i32.load offset=165888 (local.get $exOff)))
          (br $lp)
        )
      )
    )
    (i32.const 0)
  )

  (func (export "emit_instance")
    (param $idx i32) (param $cellIdx i32) (param $h f64) (param $attrSeedEff i32) (param $cellLo i32) (param $cellU i32)
    (result i32)
    (local $accepted i32) (local $base i32) (local $hAttr1 i32) (local $hAttr2 i32)
    (local $headPtr i32) (local $idxOff i32) (local $inv65536 f64)
    (local.set $idxOff (i32.shl (local.get $idx) (i32.const 2)))
    (local.set $headPtr (i32.shl (local.get $cellIdx) (i32.const 2)))
    (i32.store offset=165888 (local.get $idxOff) (i32.load offset=2048 (local.get $headPtr)))
    (i32.store offset=2048 (local.get $headPtr) (local.get $idx))

    (local.set $hAttr1 (call $hash2 (local.get $attrSeedEff) (local.get $cellLo) (local.get $cellU)))
    (local.set $hAttr2 (call $hash2 (i32.xor (local.get $attrSeedEff) (i32.const 0x9e3779b9)) (local.get $cellLo) (local.get $cellU)))

    (local.set $accepted (i32.load (i32.const 148)))
    (i32.store (i32.const 148) (i32.add (local.get $accepted) (i32.const 1)))
    (local.set $base (i32.add (i32.const 264192) (i32.shl (local.get $accepted) (i32.const 5))))
    (local.set $inv65536 (f64.const 1.52587890625e-5))

    ;; OUT_INSTANCES[0..7]: ds, du, h, yaw, scale, species, variant, tint
    (f32.store (local.get $base) (f32.load offset=198656 (local.get $idxOff)))
    (f32.store offset=4 (local.get $base) (f32.load offset=231424 (local.get $idxOff)))
    (f32.store offset=8 (local.get $base) (f32.demote_f64 (local.get $h)))
    (f32.store offset=12 (local.get $base)
      (f32.demote_f64
        (f64.mul
          (f64.mul (f64.convert_i32_u (i32.and (local.get $hAttr1) (i32.const 0xffff))) (local.get $inv65536))
          (f64.const 6.283185307179586)
        )
      )
    )
    (f32.store offset=16 (local.get $base)
      (f32.demote_f64
        (f64.add
          (f64.const 0.75)
          (f64.mul
            (f64.mul (f64.convert_i32_u (i32.shr_u (local.get $hAttr1) (i32.const 16))) (local.get $inv65536))
            (f64.const 0.5)
          )
        )
      )
    )
    (f32.store offset=20 (local.get $base)
      (f32.convert_i32_s (i32.load offset=116736 (local.get $idxOff)))
    )
    (f32.store offset=24 (local.get $base)
      (f32.convert_i32_u (i32.and (i32.shr_u (local.get $hAttr2) (i32.const 30)) (i32.const 3)))
    )
    (f32.store offset=28 (local.get $base)
      (f32.demote_f64
        (f64.mul (f64.convert_i32_u (i32.and (local.get $hAttr2) (i32.const 0xffff))) (local.get $inv65536))
      )
    )
    (i32.add (local.get $accepted) (i32.const 1))
  )
)

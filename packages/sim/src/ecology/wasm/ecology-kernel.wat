;; Hand-written WebAssembly kernel for @arcward/sim ecology sampling, summaries,
;; and toroidal cellular succession + dispersal (`perf-sim-ecology-wasm`, #1484).
;; Strictly <= 4,096 bytes with zero imports for synchronous `new WebAssembly.Module`.
;;
;; Linear memory layout:
;;   [0 .. 64)   roleIsProducer: u8[64] (1 = producer, 0 = consumer/decomposer)
;;   Dynamic buffers addressed by byte offsets passed as i32 parameters.
(module
  (memory (export "mem") 2 256)

  ;; Evaluates N bilinear (sNorm, uNorm) queries on a resident (cols x rows x spCount) u16 grid
  ;; and writes planar summaries at outSummaryPtr:
  ;;   [0*stride .. 1*stride): f32[N] totalProducer
  ;;   [1*stride .. 2*stride): f32[N] totalConsumer
  ;;   [2*stride .. 3*stride): i32[N] dominantSlot
  ;;   [3*stride .. 4*stride): f32[N] dominantDensity
  ;;   [4*stride .. 5*stride): f32[N] damage
  ;; where stride = nQueries * 4 bytes.
  (func (export "sampleAndSummarizeBatch")
    (param $nQueries i32)
    (param $cols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $curPtr i32)
    (param $dmgPtr i32)
    (param $queriesPtr i32)
    (param $outDensPtr i32)
    (param $outSummaryPtr i32)

    (local $q i32)
    (local $colsF f64)
    (local $rowsF f64)
    (local $rowsMinus1F f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $sWrap f64)
    (local $uClamp f64)
    (local $fx f64)
    (local $fy f64)
    (local $c0Raw i32)
    (local $c0 i32)
    (local $c1 i32)
    (local $r0 i32)
    (local $r1 i32)
    (local $tx f64)
    (local $ty f64)
    (local $invQ f64)
    (local $w00 f64)
    (local $w10 f64)
    (local $w01 f64)
    (local $w11 f64)
    (local $b00 i32)
    (local $b10 i32)
    (local $b01 i32)
    (local $b11 i32)
    (local $sp i32)
    (local $densF32 f32)
    (local $densF64 f64)
    (local $totProd f64)
    (local $totCons f64)
    (local $domDens f64)
    (local $domIdx i32)
    (local $dmgCol i32)
    (local $dmgRow i32)
    (local $dmgVal f64)
    (local $qOff i32)
    (local $dBase i32)
    (local $stride i32)
    (local $pProd i32)
    (local $pCons i32)
    (local $pDomIdx i32)
    (local $pDomDens i32)
    (local $pDmg i32)

    (if (i32.or (i32.le_s (local.get $nQueries) (i32.const 0))
                (i32.le_s (local.get $spCount) (i32.const 0)))
      (then (return))
    )

    (local.set $invQ (f64.div (f64.const 1.0) (f64.const 65535.0)))
    (local.set $colsF (f64.convert_i32_s (local.get $cols)))
    (local.set $rowsF (f64.convert_i32_s (local.get $rows)))
    (local.set $rowsMinus1F (f64.convert_i32_s (i32.sub (local.get $rows) (i32.const 1))))
    (local.set $stride (i32.shl (local.get $nQueries) (i32.const 2)))
    (local.set $pProd (local.get $outSummaryPtr))
    (local.set $pCons (i32.add (local.get $pProd) (local.get $stride)))
    (local.set $pDomIdx (i32.add (local.get $pCons) (local.get $stride)))
    (local.set $pDomDens (i32.add (local.get $pDomIdx) (local.get $stride)))
    (local.set $pDmg (i32.add (local.get $pDomDens) (local.get $stride)))
    (local.set $dBase (local.get $outDensPtr))
    (local.set $qOff (local.get $queriesPtr))
    (local.set $q (i32.const 0))

    (loop $qLoop
      (local.set $sNorm (f64.promote_f32 (f32.load (local.get $qOff))))
      (local.set $uNorm (f64.promote_f32 (f32.load (i32.add (local.get $qOff) (i32.const 4)))))

      ;; Wrap sNorm into [0, 1)
      (local.set $sWrap (f64.sub (local.get $sNorm) (f64.floor (local.get $sNorm))))
      (if (f64.ge (local.get $sWrap) (f64.const 1.0))
        (then (local.set $sWrap (f64.const 0.0)))
      )
      ;; Clamp uNorm into [-1, 1]
      (local.set $uClamp (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $uNorm))))

      ;; Near-cell damage lookup matching state.ts: floor(sWrap * cols), floor((uClamp + 1)*0.5*rows)
      (local.set $dmgCol (i32.trunc_f64_s (f64.floor (f64.mul (local.get $sWrap) (local.get $colsF)))))
      (if (i32.ge_s (local.get $dmgCol) (local.get $cols))
        (then (local.set $dmgCol (i32.sub (local.get $cols) (i32.const 1))))
      )
      (local.set $dmgRow
        (i32.trunc_f64_s
          (f64.floor
            (f64.mul
              (f64.mul (f64.add (local.get $uClamp) (f64.const 1.0)) (f64.const 0.5))
              (local.get $rowsF)))))
      (if (i32.ge_s (local.get $dmgRow) (local.get $rows))
        (then (local.set $dmgRow (i32.sub (local.get $rows) (i32.const 1))))
      )
      (local.set $dmgVal
        (f64.mul
          (f64.convert_i32_u
            (i32.load16_u
              (i32.add
                (local.get $dmgPtr)
                (i32.shl (i32.add (i32.mul (local.get $dmgCol) (local.get $rows)) (local.get $dmgRow)) (i32.const 1)))))
          (local.get $invQ)))

      ;; Bilinear corners & weights
      (local.set $fx (f64.sub (f64.mul (local.get $sWrap) (local.get $colsF)) (f64.const 0.5)))
      (local.set $c0Raw (i32.trunc_f64_s (f64.floor (local.get $fx))))
      (local.set $tx (f64.sub (local.get $fx) (f64.convert_i32_s (local.get $c0Raw))))
      (local.set $c0 (i32.rem_s (i32.add (i32.rem_s (local.get $c0Raw) (local.get $cols)) (local.get $cols)) (local.get $cols)))
      (local.set $c1 (i32.add (local.get $c0) (i32.const 1)))
      (if (i32.ge_s (local.get $c1) (local.get $cols))
        (then (local.set $c1 (i32.const 0)))
      )

      (local.set $fy
        (f64.sub
          (f64.mul
            (f64.mul (f64.add (local.get $uClamp) (f64.const 1.0)) (f64.const 0.5))
            (local.get $rowsF))
          (f64.const 0.5)))

      (if (f64.le (local.get $fy) (f64.const 0.0))
        (then
          (local.set $r0 (i32.const 0))
          (local.set $r1 (i32.const 0))
          (local.set $ty (f64.const 0.0))
        )
        (else
          (if (f64.ge (local.get $fy) (local.get $rowsMinus1F))
            (then
              (local.set $r0 (i32.sub (local.get $rows) (i32.const 1)))
              (local.set $r1 (local.get $r0))
              (local.set $ty (f64.const 0.0))
            )
            (else
              (local.set $r0 (i32.trunc_f64_s (f64.floor (local.get $fy))))
              (local.set $r1 (i32.add (local.get $r0) (i32.const 1)))
              (local.set $ty (f64.sub (local.get $fy) (f64.convert_i32_s (local.get $r0))))
            )
          )
        )
      )

      (local.set $w00 (f64.mul (f64.mul (f64.sub (f64.const 1.0) (local.get $tx)) (f64.sub (f64.const 1.0) (local.get $ty))) (local.get $invQ)))
      (local.set $w10 (f64.mul (f64.mul (local.get $tx) (f64.sub (f64.const 1.0) (local.get $ty))) (local.get $invQ)))
      (local.set $w01 (f64.mul (f64.mul (f64.sub (f64.const 1.0) (local.get $tx)) (local.get $ty)) (local.get $invQ)))
      (local.set $w11 (f64.mul (f64.mul (local.get $tx) (local.get $ty)) (local.get $invQ)))

      (local.set $b00 (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $c0) (local.get $rows)) (local.get $r0)) (local.get $spCount)) (i32.const 1))))
      (local.set $b10 (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $c1) (local.get $rows)) (local.get $r0)) (local.get $spCount)) (i32.const 1))))
      (local.set $b01 (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $c0) (local.get $rows)) (local.get $r1)) (local.get $spCount)) (i32.const 1))))
      (local.set $b11 (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $c1) (local.get $rows)) (local.get $r1)) (local.get $spCount)) (i32.const 1))))

      (local.set $totProd (f64.const 0.0))
      (local.set $totCons (f64.const 0.0))
      (local.set $domDens (f64.const 0.0))
      (local.set $domIdx (i32.const -1))
      (local.set $sp (i32.const 0))

      (loop $spLoop
        (local.set $densF64
          (f64.add
            (f64.add
              (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $b00))) (local.get $w00))
              (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $b10))) (local.get $w10)))
            (f64.add
              (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $b01))) (local.get $w01))
              (f64.mul (f64.convert_i32_u (i32.load16_u (local.get $b11))) (local.get $w11)))))

        (local.set $densF32 (f32.demote_f64 (local.get $densF64)))
        (f32.store (local.get $dBase) (local.get $densF32))
        ;; Accumulate promoted f32 to match TS Float32Array readback bit-for-bit.
        (local.set $densF64 (f64.promote_f32 (local.get $densF32)))

        (if (i32.load8_u (local.get $sp))
          (then (local.set $totProd (f64.add (local.get $totProd) (local.get $densF64))))
          (else (local.set $totCons (f64.add (local.get $totCons) (local.get $densF64))))
        )
        (if (f64.gt (local.get $densF64) (local.get $domDens))
          (then
            (local.set $domDens (local.get $densF64))
            (local.set $domIdx (local.get $sp))
          )
        )

        (local.set $b00 (i32.add (local.get $b00) (i32.const 2)))
        (local.set $b10 (i32.add (local.get $b10) (i32.const 2)))
        (local.set $b01 (i32.add (local.get $b01) (i32.const 2)))
        (local.set $b11 (i32.add (local.get $b11) (i32.const 2)))
        (local.set $dBase (i32.add (local.get $dBase) (i32.const 4)))
        (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
        (br_if $spLoop (i32.lt_s (local.get $sp) (local.get $spCount)))
      )

      (f32.store (local.get $pProd) (f32.demote_f64 (local.get $totProd)))
      (f32.store (local.get $pCons) (f32.demote_f64 (local.get $totCons)))
      (i32.store (local.get $pDomIdx) (local.get $domIdx))
      (f32.store (local.get $pDomDens) (f32.demote_f64 (local.get $domDens)))
      (f32.store (local.get $pDmg) (f32.demote_f64 (local.get $dmgVal)))

      (local.set $pProd (i32.add (local.get $pProd) (i32.const 4)))
      (local.set $pCons (i32.add (local.get $pCons) (i32.const 4)))
      (local.set $pDomIdx (i32.add (local.get $pDomIdx) (i32.const 4)))
      (local.set $pDomDens (i32.add (local.get $pDomDens) (i32.const 4)))
      (local.set $pDmg (i32.add (local.get $pDmg) (i32.const 4)))
      (local.set $qOff (i32.add (local.get $qOff) (i32.const 8)))
      (local.set $q (i32.add (local.get $q) (i32.const 1)))
      (br_if $qLoop (i32.lt_s (local.get $q) (local.get $nQueries)))
    )
  )

  ;; Fixed-point Q0.16 cellular succession, 4-neighbor toroidal dispersal across [startCol, startCol+sliceCols),
  ;; damage recovery, and slice biomass/damage aggregation in a single pass.
  ;; Writes f64[3] = [sumProducerQ16, sumConsumerQ16, sumDamageQ16] to outStatsPtr.
  (func (export "stepDispersalAndMetrics")
    (param $cols i32)
    (param $startCol i32)
    (param $sliceCols i32)
    (param $rows i32)
    (param $spCount i32)
    (param $curPtr i32)
    (param $nextPtr i32)
    (param $dmgPtr i32)
    (param $outStatsPtr i32)
    (param $prodBoostQ16 i32)
    (param $mortDecayQ16 i32)
    (param $dispQ16 i32)
    (param $recoveryQ16 i32)

    (local $k i32)
    (local $col i32)
    (local $wCol i32)
    (local $eCol i32)
    (local $r i32)
    (local $nRow i32)
    (local $sRow i32)
    (local $cellIdx i32)
    (local $dmgByte i32)
    (local $dmg i32)
    (local $dmgNew i32)
    (local $viab i32)
    (local $bC i32)
    (local $bN i32)
    (local $bS i32)
    (local $bW i32)
    (local $bE i32)
    (local $bOut i32)
    (local $sp i32)
    (local $spByte i32)
    (local $isProd i32)
    (local $pC i32)
    (local $pN i32)
    (local $pS i32)
    (local $pW i32)
    (local $pE i32)
    (local $pOut i32)
    (local $v i32)
    (local $vN i32)
    (local $vS i32)
    (local $vW i32)
    (local $vE i32)
    (local $lap i32)
    (local $dispDelta i32)
    (local $bioDelta i32)
    (local $headroom i32)
    (local $vNext i32)
    (local $sumProd i64)
    (local $sumCons i64)
    (local $sumDmg i64)

    (local.set $sumProd (i64.const 0))
    (local.set $sumCons (i64.const 0))
    (local.set $sumDmg (i64.const 0))

    (if (i32.or (i32.le_s (local.get $sliceCols) (i32.const 0))
                (i32.le_s (local.get $rows) (i32.const 0)))
      (then
        (f64.store (local.get $outStatsPtr) (f64.const 0.0))
        (f64.store (i32.add (local.get $outStatsPtr) (i32.const 8)) (f64.const 0.0))
        (f64.store (i32.add (local.get $outStatsPtr) (i32.const 16)) (f64.const 0.0))
        (return)
      )
    )

    (local.set $k (i32.const 0))
    (loop $colLoop
      (local.set $col (i32.rem_s (i32.add (local.get $startCol) (local.get $k)) (local.get $cols)))
      (local.set $wCol (select (i32.sub (local.get $cols) (i32.const 1)) (i32.sub (local.get $col) (i32.const 1)) (i32.eq (local.get $col) (i32.const 0))))
      (local.set $eCol (i32.add (local.get $col) (i32.const 1)))
      (if (i32.ge_s (local.get $eCol) (local.get $cols))
        (then (local.set $eCol (i32.const 0)))
      )

      (local.set $r (i32.const 0))
      (loop $rowLoop
        (local.set $nRow (select (i32.sub (local.get $r) (i32.const 1)) (i32.const 0) (i32.gt_s (local.get $r) (i32.const 0))))
        (local.set $sRow (i32.add (local.get $r) (i32.const 1)))
        (if (i32.ge_s (local.get $sRow) (local.get $rows))
          (then (local.set $sRow (i32.sub (local.get $rows) (i32.const 1))))
        )

        (local.set $cellIdx (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $r)))
        (local.set $dmgByte (i32.add (local.get $dmgPtr) (i32.shl (local.get $cellIdx) (i32.const 1))))
        (local.set $dmg (i32.load16_u (local.get $dmgByte)))
        (local.set $dmgNew (i32.sub (local.get $dmg) (local.get $recoveryQ16)))
        (if (i32.lt_s (local.get $dmgNew) (i32.const 0))
          (then (local.set $dmgNew (i32.const 0)))
        )
        (i32.store16 (local.get $dmgByte) (local.get $dmgNew))
        (local.set $sumDmg (i64.add (local.get $sumDmg) (i64.extend_i32_u (local.get $dmgNew))))
        (local.set $viab (i32.sub (i32.const 65536) (i32.shr_u (local.get $dmgNew) (i32.const 1))))

        (local.set $bC (i32.add (local.get $curPtr) (i32.shl (i32.mul (local.get $cellIdx) (local.get $spCount)) (i32.const 1))))
        (local.set $bN (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $nRow)) (local.get $spCount)) (i32.const 1))))
        (local.set $bS (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $col) (local.get $rows)) (local.get $sRow)) (local.get $spCount)) (i32.const 1))))
        (local.set $bW (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $wCol) (local.get $rows)) (local.get $r)) (local.get $spCount)) (i32.const 1))))
        (local.set $bE (i32.add (local.get $curPtr) (i32.shl (i32.mul (i32.add (i32.mul (local.get $eCol) (local.get $rows)) (local.get $r)) (local.get $spCount)) (i32.const 1))))
        (local.set $bOut (i32.add (local.get $nextPtr) (i32.shl (i32.mul (local.get $cellIdx) (local.get $spCount)) (i32.const 1))))

        (local.set $pC (local.get $bC))
        (local.set $pN (local.get $bN))
        (local.set $pS (local.get $bS))
        (local.set $pW (local.get $bW))
        (local.set $pE (local.get $bE))
        (local.set $pOut (local.get $bOut))
        (local.set $sp (i32.const 0))
        (loop $spLoop
          (local.set $isProd (i32.load8_u (local.get $sp)))
          (local.set $v (i32.load16_u (local.get $pC)))
          (local.set $vN (i32.load16_u (local.get $pN)))
          (local.set $vS (i32.load16_u (local.get $pS)))
          (local.set $vW (i32.load16_u (local.get $pW)))
          (local.set $vE (i32.load16_u (local.get $pE)))

          ;; lap = (vN + vS + vW + vE - 4 * v) >> 2 (arithmetic shift)
          (local.set $lap
            (i32.shr_s
              (i32.sub
                (i32.add (i32.add (local.get $vN) (local.get $vS)) (i32.add (local.get $vW) (local.get $vE)))
                (i32.shl (local.get $v) (i32.const 2)))
              (i32.const 2)))
          (local.set $dispDelta (i32.shr_s (i32.mul (local.get $lap) (local.get $dispQ16)) (i32.const 16)))

          (if (local.get $isProd)
            (then
              ;; Logistic producer succession tempered by cell damage viability
              (local.set $headroom (i32.shr_u (i32.mul (i32.sub (i32.const 65535) (local.get $v)) (local.get $v)) (i32.const 16)))
              (local.set $bioDelta
                (i32.shr_s
                  (i32.mul
                    (i32.shr_s (i32.mul (local.get $headroom) (local.get $prodBoostQ16)) (i32.const 16))
                    (local.get $viab))
                  (i32.const 16)))
            )
            (else
              ;; Consumer metabolic decay
              (local.set $bioDelta (i32.sub (i32.const 0) (i32.shr_u (i32.mul (local.get $v) (local.get $mortDecayQ16)) (i32.const 16))))
            )
          )

          (local.set $vNext (i32.add (i32.add (local.get $v) (local.get $bioDelta)) (local.get $dispDelta)))
          (if (i32.lt_s (local.get $vNext) (i32.const 0))
            (then (local.set $vNext (i32.const 0)))
          )
          (if (i32.gt_s (local.get $vNext) (i32.const 65535))
            (then (local.set $vNext (i32.const 65535)))
          )
          (i32.store16 (local.get $pOut) (local.get $vNext))

          (if (local.get $isProd)
            (then (local.set $sumProd (i64.add (local.get $sumProd) (i64.extend_i32_u (local.get $vNext)))))
            (else (local.set $sumCons (i64.add (local.get $sumCons) (i64.extend_i32_u (local.get $vNext)))))
          )

          (local.set $pC (i32.add (local.get $pC) (i32.const 2)))
          (local.set $pN (i32.add (local.get $pN) (i32.const 2)))
          (local.set $pS (i32.add (local.get $pS) (i32.const 2)))
          (local.set $pW (i32.add (local.get $pW) (i32.const 2)))
          (local.set $pE (i32.add (local.get $pE) (i32.const 2)))
          (local.set $pOut (i32.add (local.get $pOut) (i32.const 2)))
          (local.set $sp (i32.add (local.get $sp) (i32.const 1)))
          (br_if $spLoop (i32.lt_s (local.get $sp) (local.get $spCount)))
        )

        (local.set $r (i32.add (local.get $r) (i32.const 1)))
        (br_if $rowLoop (i32.lt_s (local.get $r) (local.get $rows)))
      )

      (local.set $k (i32.add (local.get $k) (i32.const 1)))
      (br_if $colLoop (i32.lt_s (local.get $k) (local.get $sliceCols)))
    )

    (f64.store (local.get $outStatsPtr) (f64.convert_i64_s (local.get $sumProd)))
    (f64.store (i32.add (local.get $outStatsPtr) (i32.const 8)) (f64.convert_i64_s (local.get $sumCons)))
    (f64.store (i32.add (local.get $outStatsPtr) (i32.const 16)) (f64.convert_i64_s (local.get $sumDmg)))
  )
)

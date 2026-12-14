;; Fixed-Width v128 SIMD WAT/WASM kernel for `seedEcologyInitialPopulations` (#6124).
;; Zero external imports, bounded 10-page memory (655,360 B), no Relaxed SIMD (`0xfd 0x100..`),
;; 0-ULP bit-exact parity with `provinceAssemblage` + `compileAssemblage` in `grid.ts`.
;;
;; Memory layout:
;;   0..7        : specEcoSeed (i64, deriveSeed(spec.seed, 'ecology:province'))
;;   8..15       : bioAsmSeed (i64, deriveSeed(tree.biosphere.seed, 'assemblage'))
;;   32..127     : rankPow[12] (f64)
;;   128..383    : styleAsmBase[32] (i64, deriveSeed(bioAsmSeed, style.id))
;;   384..511    : styleStart[32] (i32, aligned to even index)
;;   512..639    : styleLen[32] (i32)
;;   1024..2047  : strScratch[1024]
;;   4096..20479 : eligKey64[2048] (i64)
;;   20480..36863: eligBaseFit[2048] (f64)
;;   36864..38911: eligRole[2048] (u8, 0..7)
;;   38912..40959: eligEcoSlot[2048] (i8, -1 or 0..31)
;;   40960..49151: cellToUniq[2048] (i32)
;;   49152..57343: chunkDom[2048] (i32)
;;   57344..65535: chunkCellS[2048] (i32)
;;   65536..73727: chunkCellU[2048] (i32)
;;   73728..90111: htSlot[4096] (i32)
;;   90112..98303: uniqStyle[2048] (i32)
;;   98304..106495: uniqCellS[2048] (i32)
;;   106496..114687: uniqCellU[2048] (i32)
;;   114688..122879: uniqLimit[2048] (i32)
;;   122880..126975: tmpFit[512] (f64)
;;   126976..127487: tmpPicked[512] (u8)
;;   127488..127519: roleBestIdx[8] (i32)
;;   127520..127583: roleBestFit[8] (f64)
;;   127584..127631: chosenIdx[12] (i32)
;;   127632..127663: roleCand[8] (i32)
;;   131072..327679: dpowInFits[24576] (f64)
;;   327680..524287: dpowOutPow[24576] (f64)
;;   524288..548863: uniqChosenSlot[24576] (i8)
;;   548864..550911: uniqCompiledCount[2048] (u8)
;;   552960..577535: uniqCompiledSlots[24576] (u8)
;;   577536..626687: uniqCompiledWeightsQ16[24576] (u16)

(module
  (memory (export "mem") 10 10)

  (func $mix64 (param $z i64) (result i64)
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30))) (i64.const 0xbf58476d1ce4e5b9)))
    (local.set $z (i64.mul (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27))) (i64.const 0x94d049bb133111eb)))
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  (func $mix64_x2 (param $z v128) (result v128)
    (local.set $z (i64x2.mul (v128.xor (local.get $z) (i64x2.shr_u (local.get $z) (i32.const 30))) (i64x2.splat (i64.const 0xbf58476d1ce4e5b9))))
    (local.set $z (i64x2.mul (v128.xor (local.get $z) (i64x2.shr_u (local.get $z) (i32.const 27))) (i64x2.splat (i64.const 0x94d049bb133111eb))))
    (v128.xor (local.get $z) (i64x2.shr_u (local.get $z) (i32.const 31)))
  )

  (func $derive_key (param $seed i64) (param $key i64) (result i64)
    (call $mix64 (i64.add (i64.add (local.get $seed) (i64.const 0x9e3779b97f4a7c15)) (local.get $key)))
  )

  (func $derive_int (param $seed i64) (param $val i64) (result i64)
    (call $derive_key (local.get $seed) (call $mix64 (i64.xor (local.get $val) (i64.const 0x243f6a8885a308d3))))
  )

  (func $roundJs (param $x f64) (result f64)
    (local $fl f64)
    (local.set $fl (f64.floor (local.get $x)))
    (if (result f64) (f64.ge (f64.sub (local.get $x) (local.get $fl)) (f64.const 0.5))
      (then (f64.add (local.get $fl) (f64.const 1.0)))
      (else (local.get $fl))
    )
  )

  ;; Hash UTF-8 string in [ptr, ptr + len) -> elementKey string tag at outPtr (i64).
  (func $elemKeyStr (export "elemKeyStr") (param $ptr i32) (param $len i32) (param $outPtr i32)
    (local $h i64) (local $end i32)
    (local.set $h (i64.const 0xcbf29ce484222325))
    (local.set $end (i32.add (local.get $ptr) (local.get $len)))
    (loop $L
      (if (i32.lt_u (local.get $ptr) (local.get $end))
        (then
          (local.set $h (i64.mul (i64.xor (local.get $h) (i64.load8_u (local.get $ptr))) (i64.const 0x00000100000001b3)))
          (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
          (br $L))))
    (i64.store (local.get $outPtr)
      (call $mix64 (i64.xor (local.get $h) (i64.const 0x13198a2e03707344))))
  )

  ;; Compute deriveSeed(bioAsmSeed, styleIdStr) -> styleAsmBase[styleIdx].
  (func (export "setStyleAsmBase") (param $styleIdx i32) (param $ptr i32) (param $len i32)
    (local $k i64)
    (call $elemKeyStr (local.get $ptr) (local.get $len) (i32.const 1024))
    (local.set $k (i64.load (i32.const 1024)))
    (i64.store offset=128 (i32.shl (local.get $styleIdx) (i32.const 3))
      (call $derive_key (i64.load (i32.const 8)) (local.get $k)))
  )

  ;; Returns 1 if species a outperforms b: fit(a) > fit(b) || (fit(a) == fit(b) && idx(a) < idx(b)).
  (func $beats (param $ia i32) (param $ib i32) (result i32)
    (local $fa f64) (local $fb f64)
    (local.set $fa (f64.load offset=122880 (i32.shl (local.get $ia) (i32.const 3))))
    (local.set $fb (f64.load offset=122880 (i32.shl (local.get $ib) (i32.const 3))))
    (if (result i32) (f64.gt (local.get $fa) (local.get $fb))
      (then (i32.const 1))
      (else
        (if (result i32) (f64.eq (local.get $fa) (local.get $fb))
          (then (i32.lt_s (local.get $ia) (local.get $ib)))
          (else (i32.const 0))
        )
      )
    )
  )

  ;; Insertion sort n items at byte offset $base (array of i32 indices) descending by $beats.
  (func $sortIdxDesc (param $base i32) (param $n i32)
    (local $i i32) (local $j i32) (local $key i32) (local $prev i32)
    (local.set $i (i32.const 1))
    (block $done
      (loop $outer
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
        (local.set $key (i32.load (i32.add (local.get $base) (i32.shl (local.get $i) (i32.const 2)))))
        (local.set $j (i32.sub (local.get $i) (i32.const 1)))
        (block $innerDone
          (loop $inner
            (br_if $innerDone (i32.lt_s (local.get $j) (i32.const 0)))
            (local.set $prev (i32.load (i32.add (local.get $base) (i32.shl (local.get $j) (i32.const 2)))))
            (br_if $innerDone (i32.eqz (call $beats (local.get $key) (local.get $prev))))
            (i32.store (i32.add (local.get $base) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2))) (local.get $prev))
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $inner)
          )
        )
        (i32.store (i32.add (local.get $base) (i32.shl (i32.add (local.get $j) (i32.const 1)) (i32.const 2))) (local.get $key))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $outer)
      )
    )
  )

  (func $pcg_u32_from_old (param $old i64) (result i32)
    (local $xs i32)
    (local.set $xs (i32.wrap_i64 (i64.shr_u (i64.xor (i64.shr_u (local.get $old) (i64.const 18)) (local.get $old)) (i64.const 27))))
    (i32.rotr (local.get $xs) (i32.wrap_i64 (i64.shr_u (local.get $old) (i64.const 59))))
  )

  ;; Deduplicates [0..chunkCells) province cells, scores all eligible species via v128 i64x2/f64x2 SIMD,
  ;; selects top-12 role-diverse members per unique cell, packs chosenFits into dpowInFits,
  ;; and returns (uniqCount << 16) | totalDpowCount.
  (func (export "selectUniqueChunk") (param $chunkCells i32) (result i32)
    (local $k i32) (local $k4 i32) (local $dom i32) (local $cs i32) (local $cu i32)
    (local $h i32) (local $slot i32) (local $uniqCount i32)
    (local $u i32) (local $u4 i32) (local $start i32) (local $len i32)
    (local $provSeed i64) (local $asmSeed i64)
    (local $asmSeed2 v128) (local $gamma2 v128) (local $pcgSalt2 v128) (local $pcgMul2 v128) (local $scale2 v128) (local $minFit2 v128)
    (local $e i32) (local $e4 i32) (local $e8 i32) (local $sOff8 i32)
    (local $s2 v128) (local $inc2 v128) (local $old2 v128) (local $u0 i32) (local $u1 i32)
    (local $fit2 v128) (local $fit f64) (local $s i64) (local $inc i64) (local $old i64)
    (local $r i32) (local $r4 i32) (local $r8 i32) (local $limit i32) (local $nRoles i32) (local $picked i32)
    (local $bestIdx i32) (local $dpowOff i32) (local $cIdx i32) (local $outSlotOff i32)

    ;; Clear htSlot[0..4095] to -1.
    (memory.fill (i32.const 73728) (i32.const 255) (i32.const 16384))
    (local.set $uniqCount (i32.const 0))

    (local.set $k (i32.const 0))
    (block $dedupDone
      (loop $dedupLoop
        (br_if $dedupDone (i32.ge_s (local.get $k) (local.get $chunkCells)))
        (local.set $k4 (i32.shl (local.get $k) (i32.const 2)))
        (local.set $dom (i32.load offset=49152 (local.get $k4)))
        (if (i32.or (i32.lt_s (local.get $dom) (i32.const 0)) (i32.ge_s (local.get $dom) (i32.const 32)))
          (then
            (i32.store offset=40960 (local.get $k4) (i32.const -1))
          )
          (else
            (if (i32.le_s (i32.load offset=512 (i32.shl (local.get $dom) (i32.const 2))) (i32.const 0))
              (then (i32.store offset=40960 (local.get $k4) (i32.const -1)))
              (else
                (local.set $cs (i32.load offset=57344 (local.get $k4)))
                (local.set $cu (i32.load offset=65536 (local.get $k4)))
                (local.set $h
                  (i32.and
                    (i32.xor
                      (i32.xor (i32.mul (local.get $dom) (i32.const 73856093)) (i32.mul (local.get $cs) (i32.const 19349663)))
                      (i32.mul (local.get $cu) (i32.const 83492791)))
                    (i32.const 4095)))
                (block $probeDone
                  (loop $probeLoop
                    (local.set $slot (i32.load offset=73728 (i32.shl (local.get $h) (i32.const 2))))
                    (if (i32.lt_s (local.get $slot) (i32.const 0))
                      (then
                        (local.set $u (local.get $uniqCount))
                        (local.set $u4 (i32.shl (local.get $u) (i32.const 2)))
                        (i32.store offset=73728 (i32.shl (local.get $h) (i32.const 2)) (local.get $u))
                        (i32.store offset=90112 (local.get $u4) (local.get $dom))
                        (i32.store offset=98304 (local.get $u4) (local.get $cs))
                        (i32.store offset=106496 (local.get $u4) (local.get $cu))
                        (i32.store offset=40960 (local.get $k4) (local.get $u))
                        (local.set $uniqCount (i32.add (local.get $uniqCount) (i32.const 1)))
                        (br $probeDone)
                      )
                    )
                    (local.set $u4 (i32.shl (local.get $slot) (i32.const 2)))
                    (if (i32.and
                          (i32.eq (i32.load offset=90112 (local.get $u4)) (local.get $dom))
                          (i32.and
                            (i32.eq (i32.load offset=98304 (local.get $u4)) (local.get $cs))
                            (i32.eq (i32.load offset=106496 (local.get $u4)) (local.get $cu))))
                      (then
                        (i32.store offset=40960 (local.get $k4) (local.get $slot))
                        (br $probeDone)
                      )
                    )
                    (local.set $h (i32.and (i32.add (local.get $h) (i32.const 1)) (i32.const 4095)))
                    (br $probeLoop)
                  )
                )
              )
            )
          )
        )
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $dedupLoop)
      )
    )

    (local.set $gamma2 (i64x2.splat (i64.const 0x9e3779b97f4a7c15)))
    (local.set $pcgSalt2 (i64x2.splat (i64.const 0xda942042e4dd58b5)))
    (local.set $pcgMul2 (i64x2.splat (i64.const 0x5851f42d4c957f2d)))
    (local.set $scale2 (f64x2.splat (f64.const 3.259629011154175e-11))) ;; 0.14 * 2^-32
    (local.set $minFit2 (v128.const f64x2 0.01 0.01))

    (local.set $dpowOff (i32.const 0))
    (local.set $u (i32.const 0))
    (block $uniqDone
      (loop $uniqLoop
        (br_if $uniqDone (i32.ge_s (local.get $u) (local.get $uniqCount)))
        (local.set $u4 (i32.shl (local.get $u) (i32.const 2)))
        (local.set $dom (i32.load offset=90112 (local.get $u4)))
        (local.set $cs (i32.load offset=98304 (local.get $u4)))
        (local.set $cu (i32.load offset=106496 (local.get $u4)))
        (local.set $start (i32.load offset=384 (i32.shl (local.get $dom) (i32.const 2))))
        (local.set $len (i32.load offset=512 (i32.shl (local.get $dom) (i32.const 2))))

        ;; provSeed = derive_int(derive_int(specEcoSeed, sign_ext(cs)), sign_ext(cu))
        (local.set $provSeed
          (call $derive_int
            (call $derive_int (i64.load (i32.const 0)) (i64.extend_i32_s (local.get $cs)))
            (i64.extend_i32_s (local.get $cu))))
        ;; asmSeed = derive_int(derive_int(styleAsmBase[dom], seedHi), seedLo)
        (local.set $asmSeed
          (call $derive_int
            (call $derive_int
              (i64.load offset=128 (i32.shl (local.get $dom) (i32.const 3)))
              (i64.shr_u (local.get $provSeed) (i64.const 32)))
            (i64.and (local.get $provSeed) (i64.const 0xffffffff))))

        (local.set $asmSeed2 (i64x2.add (i64x2.splat (local.get $asmSeed)) (local.get $gamma2)))
        (local.set $e (i32.const 0))
        (block $vecDone
          (loop $vecLoop
            (br_if $vecDone (i32.gt_s (i32.add (local.get $e) (i32.const 2)) (local.get $len)))
            (local.set $sOff8 (i32.shl (i32.add (local.get $start) (local.get $e)) (i32.const 3)))
            (local.set $s2 (call $mix64_x2 (i64x2.add (local.get $asmSeed2) (v128.load offset=4096 (local.get $sOff8)))))
            (local.set $inc2 (v128.or (i64x2.shl (call $mix64_x2 (v128.xor (local.get $s2) (local.get $pcgSalt2))) (i32.const 1)) (i64x2.splat (i64.const 1))))
            (local.set $old2 (i64x2.add (i64x2.mul (i64x2.add (local.get $inc2) (local.get $s2)) (local.get $pcgMul2)) (local.get $inc2)))
            (local.set $u0 (call $pcg_u32_from_old (i64x2.extract_lane 0 (local.get $old2))))
            (local.set $u1 (call $pcg_u32_from_old (i64x2.extract_lane 1 (local.get $old2))))
            (local.set $fit2
              (f64x2.max
                (local.get $minFit2)
                (f64x2.add
                  (v128.load offset=20480 (local.get $sOff8))
                  (f64x2.mul
                    (local.get $scale2)
                    (f64x2.convert_low_i32x4_u (i32x4.replace_lane 1 (i32x4.splat (local.get $u0)) (local.get $u1)))))))
            (v128.store offset=122880 (i32.shl (local.get $e) (i32.const 3)) (local.get $fit2))
            (local.set $e (i32.add (local.get $e) (i32.const 2)))
            (br $vecLoop)
          )
        )
        (if (i32.lt_s (local.get $e) (local.get $len))
          (then
            (local.set $sOff8 (i32.shl (i32.add (local.get $start) (local.get $e)) (i32.const 3)))
            (local.set $s (call $derive_key (local.get $asmSeed) (i64.load offset=4096 (local.get $sOff8))))
            (local.set $inc (i64.or (i64.shl (call $mix64 (i64.xor (local.get $s) (i64.const 0xda942042e4dd58b5))) (i64.const 1)) (i64.const 1)))
            (local.set $old (i64.add (i64.mul (i64.add (local.get $inc) (local.get $s)) (i64.const 0x5851f42d4c957f2d)) (local.get $inc)))
            (local.set $fit
              (f64.max (f64.const 0.01)
                (f64.add (f64.load offset=20480 (local.get $sOff8))
                  (f64.mul (f64.const 3.259629011154175e-11) (f64.convert_i32_u (call $pcg_u32_from_old (local.get $old)))))))
            (f64.store offset=122880 (i32.shl (local.get $e) (i32.const 3)) (local.get $fit))
          )
        )

        ;; Select top-12 role-diverse members.
        (local.set $limit (if (result i32) (i32.lt_s (local.get $len) (i32.const 12)) (then (local.get $len)) (else (i32.const 12))))
        (i32.store offset=114688 (local.get $u4) (local.get $limit))
        (memory.fill (i32.const 126976) (i32.const 0) (local.get $len))
        (memory.fill (i32.const 127488) (i32.const 255) (i32.const 32))

        ;; Single O(len) pass for highest-fit index per role (ties broken by ascending e).
        (local.set $e (i32.const 0))
        (block $rolePassDone
          (loop $rolePass
            (br_if $rolePassDone (i32.ge_s (local.get $e) (local.get $len)))
            (local.set $r (i32.load8_u offset=36864 (i32.add (local.get $start) (local.get $e))))
            (local.set $r4 (i32.shl (local.get $r) (i32.const 2)))
            (local.set $r8 (i32.shl (local.get $r) (i32.const 3)))
            (local.set $fit (f64.load offset=122880 (i32.shl (local.get $e) (i32.const 3))))
            (if (i32.or
                  (i32.lt_s (i32.load offset=127488 (local.get $r4)) (i32.const 0))
                  (f64.gt (local.get $fit) (f64.load offset=127520 (local.get $r8))))
              (then
                (i32.store offset=127488 (local.get $r4) (local.get $e))
                (f64.store offset=127520 (local.get $r8) (local.get $fit))
              )
            )
            (local.set $e (i32.add (local.get $e) (i32.const 1)))
            (br $rolePass)
          )
        )

        ;; Gather present role champions & sort descending, take into chosenIdx[0..nRoles-1].
        (local.set $nRoles (i32.const 0))
        (local.set $r (i32.const 0))
        (block $rgDone
          (loop $rgLoop
            (br_if $rgDone (i32.ge_s (local.get $r) (i32.const 8)))
            (local.set $cIdx (i32.load offset=127488 (i32.shl (local.get $r) (i32.const 2))))
            (if (i32.ge_s (local.get $cIdx) (i32.const 0))
              (then
                (i32.store offset=127632 (i32.shl (local.get $nRoles) (i32.const 2)) (local.get $cIdx))
                (local.set $nRoles (i32.add (local.get $nRoles) (i32.const 1)))
              )
            )
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $rgLoop)
          )
        )
        (call $sortIdxDesc (i32.const 127632) (local.get $nRoles))

        (local.set $picked (if (result i32) (i32.lt_s (local.get $nRoles) (local.get $limit)) (then (local.get $nRoles)) (else (local.get $limit))))
        (local.set $r (i32.const 0))
        (block $cpRoleDone
          (loop $cpRole
            (br_if $cpRoleDone (i32.ge_s (local.get $r) (local.get $picked)))
            (local.set $cIdx (i32.load offset=127632 (i32.shl (local.get $r) (i32.const 2))))
            (i32.store offset=127584 (i32.shl (local.get $r) (i32.const 2)) (local.get $cIdx))
            (i32.store8 offset=126976 (local.get $cIdx) (i32.const 1))
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $cpRole)
          )
        )

        ;; Fill remaining slots (limit - picked) with highest unpicked fits.
        (block $fillDone
          (loop $fillLoop
            (br_if $fillDone (i32.ge_s (local.get $picked) (local.get $limit)))
            (local.set $bestIdx (i32.const -1))
            (local.set $e (i32.const 0))
            (block $scanDone
              (loop $scanLoop
                (br_if $scanDone (i32.ge_s (local.get $e) (local.get $len)))
                (if (i32.eqz (i32.load8_u offset=126976 (local.get $e)))
                  (then
                    (if (i32.lt_s (local.get $bestIdx) (i32.const 0))
                      (then (local.set $bestIdx (local.get $e)))
                      (else
                        (if (call $beats (local.get $e) (local.get $bestIdx))
                          (then (local.set $bestIdx (local.get $e)))
                        )
                      )
                    )
                  )
                )
                (local.set $e (i32.add (local.get $e) (i32.const 1)))
                (br $scanLoop)
              )
            )
            (i32.store offset=127584 (i32.shl (local.get $picked) (i32.const 2)) (local.get $bestIdx))
            (i32.store8 offset=126976 (local.get $bestIdx) (i32.const 1))
            (local.set $picked (i32.add (local.get $picked) (i32.const 1)))
            (br $fillLoop)
          )
        )

        ;; Sort final <= 12 chosen indices descending by (fit, -idx).
        (call $sortIdxDesc (i32.const 127584) (local.get $limit))

        ;; Emit dpowInFits[dpowOff..dpowOff+limit) and uniqChosenSlot[u*12..].
        (local.set $outSlotOff (i32.mul (local.get $u) (i32.const 12)))
        (local.set $r (i32.const 0))
        (block $emitDone
          (loop $emitLoop
            (br_if $emitDone (i32.ge_s (local.get $r) (local.get $limit)))
            (local.set $cIdx (i32.load offset=127584 (i32.shl (local.get $r) (i32.const 2))))
            (f64.store offset=131072
              (i32.shl (i32.add (local.get $dpowOff) (local.get $r)) (i32.const 3))
              (f64.load offset=122880 (i32.shl (local.get $cIdx) (i32.const 3))))
            (i32.store8 offset=524288
              (i32.add (local.get $outSlotOff) (local.get $r))
              (i32.load8_u offset=38912 (i32.add (local.get $start) (local.get $cIdx))))
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $emitLoop)
          )
        )
        (local.set $dpowOff (i32.add (local.get $dpowOff) (local.get $limit)))
        (local.set $u (i32.add (local.get $u) (i32.const 1)))
        (br $uniqLoop)
      )
    )

    (i32.or (i32.shl (local.get $uniqCount) (i32.const 16)) (local.get $dpowOff))
  )

  ;; Normalizes dpowOutPow * rankPow per unique cell and stores Q16 weights + ecology slots.
  (func (export "finishUniqueChunk") (param $uniqCount i32)
    (local $u i32) (local $limit i32) (local $dpowOff i32) (local $r i32)
    (local $w f64) (local $total f64) (local $hasTotal i32) (local $fallback f64)
    (local $slot i32) (local $abund f64) (local $wq16 i32) (local $outC i32)
    (local $slotBase i32)

    (local.set $dpowOff (i32.const 0))
    (local.set $u (i32.const 0))
    (block $uDone
      (loop $uLoop
        (br_if $uDone (i32.ge_s (local.get $u) (local.get $uniqCount)))
        (local.set $limit (i32.load offset=114688 (i32.shl (local.get $u) (i32.const 2))))
        (local.set $slotBase (i32.mul (local.get $u) (i32.const 12)))

        (local.set $total (f64.const 0.0))
        (local.set $r (i32.const 0))
        (block $sumDone
          (loop $sumLoop
            (br_if $sumDone (i32.ge_s (local.get $r) (local.get $limit)))
            (local.set $w
              (f64.mul
                (f64.load offset=327680 (i32.shl (i32.add (local.get $dpowOff) (local.get $r)) (i32.const 3)))
                (f64.load offset=32 (i32.shl (local.get $r) (i32.const 3)))))
            (if (i32.eqz (f64.gt (local.get $w) (f64.const 0.0)))
              (then (local.set $w (f64.const 0.0)))
            )
            (f64.store offset=327680 (i32.shl (i32.add (local.get $dpowOff) (local.get $r)) (i32.const 3)) (local.get $w))
            (local.set $total (f64.add (local.get $total) (local.get $w)))
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $sumLoop)
          )
        )

        (local.set $hasTotal (i32.and (f64.eq (local.get $total) (local.get $total)) (f64.gt (local.get $total) (f64.const 0.0))))
        (local.set $fallback (f64.div (f64.const 1.0) (f64.convert_i32_s (local.get $limit))))
        (local.set $outC (i32.const 0))
        (local.set $r (i32.const 0))
        (block $wDone
          (loop $wLoop
            (br_if $wDone (i32.ge_s (local.get $r) (local.get $limit)))
            (local.set $slot (i32.load8_s offset=524288 (i32.add (local.get $slotBase) (local.get $r))))
            (if (i32.ge_s (local.get $slot) (i32.const 0))
              (then
                (local.set $abund
                  (if (result f64) (local.get $hasTotal)
                    (then (f64.div (f64.load offset=327680 (i32.shl (i32.add (local.get $dpowOff) (local.get $r)) (i32.const 3))) (local.get $total)))
                    (else (local.get $fallback))))
                (local.set $abund (f64.min (f64.const 0.85) (f64.max (f64.const 0.04) (f64.mul (local.get $abund) (f64.const 2.2)))))
                (local.set $wq16 (i32.trunc_f64_s (call $roundJs (f64.mul (local.get $abund) (f64.const 65535.0)))))
                (if (i32.gt_s (local.get $wq16) (i32.const 65535)) (then (local.set $wq16 (i32.const 65535))))
                (i32.store8 offset=552960 (i32.add (local.get $slotBase) (local.get $outC)) (local.get $slot))
                (i32.store16 offset=577536 (i32.shl (i32.add (local.get $slotBase) (local.get $outC)) (i32.const 1)) (local.get $wq16))
                (local.set $outC (i32.add (local.get $outC) (i32.const 1)))
              )
            )
            (local.set $r (i32.add (local.get $r) (i32.const 1)))
            (br $wLoop)
          )
        )
        (i32.store8 offset=548864 (local.get $u) (local.get $outC))
        (local.set $dpowOff (i32.add (local.get $dpowOff) (local.get $limit)))
        (local.set $u (i32.add (local.get $u) (i32.const 1)))
        (br $uLoop)
      )
    )
  )
)

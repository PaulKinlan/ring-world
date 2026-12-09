;; Zero-import <= 4,096 B WAT/WASM placement kernel for `KelpForestPass`
;; (`packages/render/src/kelp-forest/placement.ts`, Refs #736, #3111).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   0..127       f64 cfgF64[16]:
;;                  [0] circM, [1] cellS, [2] cellU, [3] uLimit,
;;                  [4] spawnChance, [5] camAbsS, [6] camU
;;   128..191     i32 cfgI32[16]:
;;                  [0] camCellS, [1] camCellU, [2] cellsAround, [3] radiusCells,
;;                  [4] seed, [5] winPairs, [6] candCount, [7] slotCount, [8] maxOut
;;   512..2335    f64 candS[228]
;;   2336..4159   f64 candU[228]
;;   4160..5983   f64 candCanopyR[228]
;;   5984..6895   u32 candH0[228]
;;   6896..7807   u32 candH1[228]
;;   7808..8719   u32 candH2[228]
;;   8720..9103   i32 pickIdx[96]
;;   9216..9983   f64 pickBedH[96]
;;   10240..17919 f64 slots SoA (10 fields x 96 x 8 B = 768 B stride):
;;                  +0    absS
;;                  +768  u
;;                  +1536 bedH
;;                  +2304 topZ
;;                  +3072 canopyR
;;                  +3840 frondHW
;;                  +4608 yawRad
;;                  +5376 phase01
;;                  +6144 swayAmp
;;                  +6912 amberTint
;;   20480..25087 f32 outPacked[96 * 12]

(module
  (memory (export "mem") 1 1)

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local.set $r
      (f64.sub
        (local.get $a)
        (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $n))) (local.get $n))
      )
    )
    (if (f64.eq (local.get $r) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $n)))
        (if (f64.ge (local.get $r) (local.get $n)) (then (return (f64.const 0.0))))
      )
    )
    (local.get $r)
  )

  (func $wrapDeltaS (param $targetS f64) (param $originS f64) (param $circM f64) (result f64)
    (local $d f64)
    (local.set $d (call $floorMod (f64.sub (local.get $targetS) (local.get $originS)) (local.get $circM)))
    (if (f64.gt (local.get $d) (f64.mul (local.get $circM) (f64.const 0.5)))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
    )
    (local.get $d)
  )

  (func $avalanche (param $x i32) (result i32)
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  (func $hashU32 (param $a i32) (param $b i32) (param $c i32) (result i32)
    (call $avalanche
      (i32.xor
        (i32.xor
          (i32.mul (local.get $a) (i32.const 0x9e3779b1))
          (i32.mul (local.get $b) (i32.const 0x85ebca77))
        )
        (i32.mul (local.get $c) (i32.const 0xc2b2ae3d))
      )
    )
  )

  (func $mixHashU32 (param $h i32) (param $salt i32) (result i32)
    (call $avalanche (i32.xor (local.get $h) (local.get $salt)))
  )

  (func $hashUnit (param $h i32) (result f64)
    (f64.mul (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff))) (f64.const 0x1p-24))
  )

  (func $isWindowStrip (param $sNorm f64) (param $pairs f64) (result i32)
    (local $f f64)
    (local $p f64)
    (local.set $f (call $floorMod (local.get $sNorm) (f64.const 1.0)))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (local.get $pairs)) (f64.const 1.0)))
    (f64.ge (local.get $p) (f64.const 0.5))
  )

  (func $isKelpInWindow (param $absS f64) (param $circM f64) (param $canopyR f64) (param $pairsI i32) (result i32)
    (local $sNorm f64)
    (local $marginNorm f64)
    (local $pairs f64)
    (if (i32.le_s (local.get $pairsI) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $pairs (f64.convert_i32_s (local.get $pairsI)))
    (local.set $sNorm (f64.div (call $floorMod (local.get $absS) (local.get $circM)) (local.get $circM)))
    (local.set $marginNorm
      (f64.add
        (f64.const 0.015)
        (f64.div (f64.max (f64.const 0.0) (f64.mul (local.get $canopyR) (f64.const 1.5))) (local.get $circM))
      )
    )
    (if (call $isWindowStrip (local.get $sNorm) (local.get $pairs)) (then (return (i32.const 1))))
    (if (call $isWindowStrip (f64.sub (local.get $sNorm) (local.get $marginNorm)) (local.get $pairs))
      (then (return (i32.const 1)))
    )
    (call $isWindowStrip (f64.add (local.get $sNorm) (local.get $marginNorm)) (local.get $pairs))
  )

  (func (export "prepKelpCandidates") (result i32)
    (local $circM f64)
    (local $cellS f64)
    (local $cellU f64)
    (local $uLimit f64)
    (local $spawnChance f64)
    (local $camCellS i32)
    (local $camCellU i32)
    (local $cellsAround i32)
    (local $radiusCells i32)
    (local $seed i32)
    (local $winPairs i32)
    (local $ringIdx i32)
    (local $dsCell i32)
    (local $duCell i32)
    (local $cS i32)
    (local $cU i32)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)
    (local $worldS f64)
    (local $worldU f64)
    (local $canopyR f64)
    (local $count i32)
    (local $fOff i32)
    (local $iOff i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $cellS (f64.load (i32.const 8)))
    (local.set $cellU (f64.load (i32.const 16)))
    (local.set $uLimit (f64.load (i32.const 24)))
    (local.set $spawnChance (f64.load (i32.const 32)))
    (local.set $camCellS (i32.load (i32.const 128)))
    (local.set $camCellU (i32.load (i32.const 132)))
    (local.set $cellsAround (i32.load (i32.const 136)))
    (if (i32.le_s (local.get $cellsAround) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $radiusCells (i32.load (i32.const 140)))
    (if (i32.gt_s (local.get $radiusCells) (i32.const 7)) (then (local.set $radiusCells (i32.const 7))))
    (local.set $seed (i32.load (i32.const 144)))
    (local.set $winPairs (i32.load (i32.const 148)))

    (local.set $count (i32.const 0))
    (local.set $ringIdx (i32.const 0))
    (block $rDone
      (loop $rLp
        (br_if $rDone (i32.gt_s (local.get $ringIdx) (local.get $radiusCells)))
        (local.set $dsCell (i32.sub (i32.const 0) (local.get $ringIdx)))
        (block $dsDone
          (loop $dsLp
            (br_if $dsDone (i32.gt_s (local.get $dsCell) (local.get $ringIdx)))
            (local.set $duCell (i32.sub (i32.const 0) (local.get $ringIdx)))
            (block $duDone
              (loop $duLp
                (br_if $duDone (i32.gt_s (local.get $duCell) (local.get $ringIdx)))
                (block $cont
                  (br_if $cont (i32.ge_s (local.get $count) (i32.const 225)))
                  (if (i32.gt_s (local.get $ringIdx) (i32.const 0))
                    (then
                      (if
                        (i32.and
                          (i32.ne (if (result i32) (i32.lt_s (local.get $dsCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $dsCell))) (else (local.get $dsCell))) (local.get $ringIdx))
                          (i32.ne (if (result i32) (i32.lt_s (local.get $duCell) (i32.const 0)) (then (i32.sub (i32.const 0) (local.get $duCell))) (else (local.get $duCell))) (local.get $ringIdx))
                        )
                        (then (br $cont))
                      )
                    )
                  )
                  (local.set $cS (i32.rem_s (i32.add (local.get $camCellS) (local.get $dsCell)) (local.get $cellsAround)))
                  (if (i32.lt_s (local.get $cS) (i32.const 0))
                    (then (local.set $cS (i32.add (local.get $cS) (local.get $cellsAround))))
                  )
                  (local.set $cU (i32.add (local.get $camCellU) (local.get $duCell)))
                  (local.set $h0 (call $hashU32 (i32.xor (local.get $seed) (i32.const 0x5be0cd19)) (local.get $cS) (local.get $cU)))
                  (br_if $cont (f64.gt (call $hashUnit (local.get $h0)) (local.get $spawnChance)))

                  (local.set $h1
                    (call $hashU32
                      (i32.xor (local.get $seed) (i32.const 0x1f83d9ab))
                      (i32.add (i32.mul (local.get $cS) (i32.const 19)) (i32.const 7))
                      (i32.add (i32.mul (local.get $cU) (i32.const 37)) (i32.const 11))
                    )
                  )
                  (local.set $h2
                    (call $hashU32
                      (i32.xor (local.get $seed) (i32.const 0x9b05688c))
                      (i32.add (i32.mul (local.get $cS) (i32.const 29)) (i32.const 5))
                      (i32.add (i32.mul (local.get $cU) (i32.const 17)) (i32.const 13))
                    )
                  )

                  (local.set $worldS
                    (call $floorMod
                      (f64.add
                        (f64.mul (f64.convert_i32_s (local.get $cS)) (local.get $cellS))
                        (f64.mul (f64.add (f64.const 0.12) (f64.mul (f64.const 0.76) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 0x9e3779b1))))) (local.get $cellS))
                      )
                      (local.get $circM)
                    )
                  )
                  (local.set $worldU
                    (f64.add
                      (f64.mul (f64.convert_i32_s (local.get $cU)) (local.get $cellU))
                      (f64.mul (f64.add (f64.const 0.12) (f64.mul (f64.const 0.76) (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 0x85ebca77))))) (local.get $cellU))
                    )
                  )
                  (br_if $cont (f64.gt (f64.abs (local.get $worldU)) (local.get $uLimit)))

                  (local.set $canopyR (f64.add (f64.const 3.2) (f64.mul (call $hashUnit (local.get $h1)) (f64.const 4.4))))
                  (br_if $cont (call $isKelpInWindow (local.get $worldS) (local.get $circM) (local.get $canopyR) (local.get $winPairs)))

                  (local.set $fOff (i32.shl (local.get $count) (i32.const 3)))
                  (local.set $iOff (i32.shl (local.get $count) (i32.const 2)))
                  (f64.store offset=512 (local.get $fOff) (local.get $worldS))
                  (f64.store offset=2336 (local.get $fOff) (local.get $worldU))
                  (f64.store offset=4160 (local.get $fOff) (local.get $canopyR))
                  (i32.store offset=5984 (local.get $iOff) (local.get $h0))
                  (i32.store offset=6896 (local.get $iOff) (local.get $h1))
                  (i32.store offset=7808 (local.get $iOff) (local.get $h2))
                  (local.set $count (i32.add (local.get $count) (i32.const 1)))
                )
                (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
                (br $duLp)
              )
            )
            (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
            (br $dsLp)
          )
        )
        (local.set $ringIdx (i32.add (local.get $ringIdx) (i32.const 1)))
        (br $rLp)
      )
    )
    (i32.store (i32.const 152) (local.get $count))
    (local.get $count)
  )

  (func (export "buildKelpSlots") (param $slotCount i32) (result i32)
    (local $i i32)
    (local $k i32)
    (local $sOff i32)
    (local $cFOff i32)
    (local $cIOff i32)
    (local $h0 i32)
    (local $h1 i32)
    (local $h2 i32)

    (if (i32.le_s (local.get $slotCount) (i32.const 0))
      (then
        (i32.store (i32.const 156) (i32.const 0))
        (return (i32.const 0))
      )
    )
    (if (i32.gt_s (local.get $slotCount) (i32.const 96)) (then (local.set $slotCount (i32.const 96))))

    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $slotCount)))
        (local.set $k (i32.load offset=8720 (i32.shl (local.get $i) (i32.const 2))))
        (local.set $sOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $cFOff (i32.shl (local.get $k) (i32.const 3)))
        (local.set $cIOff (i32.shl (local.get $k) (i32.const 2)))
        (local.set $h0 (i32.load offset=5984 (local.get $cIOff)))
        (local.set $h1 (i32.load offset=6896 (local.get $cIOff)))
        (local.set $h2 (i32.load offset=7808 (local.get $cIOff)))

        (f64.store offset=10240 (local.get $sOff) (f64.load offset=512 (local.get $cFOff)))
        (f64.store offset=11008 (local.get $sOff) (f64.load offset=2336 (local.get $cFOff)))
        (f64.store offset=11776 (local.get $sOff) (f64.load offset=9216 (local.get $sOff)))
        (f64.store offset=12544 (local.get $sOff)
          (f64.min
            (f64.const -0.25)
            (f64.sub (f64.const -0.25) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 0xc2b2ae3d))) (f64.const 0.45)))
          )
        )
        (f64.store offset=13312 (local.get $sOff) (f64.load offset=4160 (local.get $cFOff)))
        (f64.store offset=14080 (local.get $sOff)
          (f64.add (f64.const 1.1) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h1) (i32.const 0x27d4eb2f))) (f64.const 1.3)))
        )
        (f64.store offset=14848 (local.get $sOff)
          (f64.mul (f64.mul (call $hashUnit (local.get $h2)) (f64.const 0x1.921fb54442d18p+1)) (f64.const 2.0))
        )
        (f64.store offset=15616 (local.get $sOff)
          (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 0x165667b1)))
        )
        (f64.store offset=16384 (local.get $sOff)
          (f64.add (f64.const 0.8) (f64.mul (call $hashUnit (call $mixHashU32 (local.get $h2) (i32.const 0x94d049bb))) (f64.const 1.4)))
        )
        (f64.store offset=17152 (local.get $sOff)
          (call $hashUnit (call $mixHashU32 (local.get $h0) (i32.const 0xbf58476d)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
    (i32.store (i32.const 156) (local.get $slotCount))
    (local.get $slotCount)
  )

  (func (export "packKelpInstances") (result i32)
    (local $circM f64)
    (local $camAbsS f64)
    (local $camU f64)
    (local $slotCount i32)
    (local $maxOut i32)
    (local $count i32)
    (local $i i32)
    (local $sOff i32)
    (local $pOff i32)

    (local.set $circM (f64.load (i32.const 0)))
    (local.set $camAbsS (f64.load (i32.const 40)))
    (local.set $camU (f64.load (i32.const 48)))
    (local.set $slotCount (i32.load (i32.const 156)))
    (if (i32.le_s (local.get $slotCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $slotCount) (i32.const 96)) (then (local.set $slotCount (i32.const 96))))
    (local.set $maxOut (i32.load (i32.const 160)))
    (if (i32.le_s (local.get $maxOut) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $maxOut) (i32.const 96)) (then (local.set $maxOut (i32.const 96))))

    (local.set $count (select (local.get $slotCount) (local.get $maxOut) (i32.lt_s (local.get $slotCount) (local.get $maxOut))))
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $sOff (i32.shl (local.get $i) (i32.const 3)))
        (local.set $pOff (i32.mul (local.get $i) (i32.const 48)))

        (f32.store offset=20480 (local.get $pOff) (f32.demote_f64 (call $wrapDeltaS (f64.load offset=10240 (local.get $sOff)) (local.get $camAbsS) (local.get $circM))))
        (f32.store offset=20484 (local.get $pOff) (f32.demote_f64 (f64.sub (f64.load offset=11008 (local.get $sOff)) (local.get $camU))))
        (f32.store offset=20488 (local.get $pOff) (f32.demote_f64 (f64.load offset=11776 (local.get $sOff))))
        (f32.store offset=20492 (local.get $pOff) (f32.demote_f64 (f64.load offset=12544 (local.get $sOff))))
        (f32.store offset=20496 (local.get $pOff) (f32.demote_f64 (f64.load offset=13312 (local.get $sOff))))
        (f32.store offset=20500 (local.get $pOff) (f32.demote_f64 (f64.load offset=14080 (local.get $sOff))))
        (f32.store offset=20504 (local.get $pOff) (f32.demote_f64 (f64.load offset=14848 (local.get $sOff))))
        (f32.store offset=20508 (local.get $pOff) (f32.demote_f64 (f64.load offset=15616 (local.get $sOff))))
        (f32.store offset=20512 (local.get $pOff) (f32.demote_f64 (f64.load offset=16384 (local.get $sOff))))
        (f32.store offset=20516 (local.get $pOff) (f32.demote_f64 (f64.load offset=17152 (local.get $sOff))))
        (f32.store offset=20520 (local.get $pOff) (f32.const 0.0))
        (f32.store offset=20524 (local.get $pOff) (f32.const 0.0))

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
    (local.get $count)
  )
)

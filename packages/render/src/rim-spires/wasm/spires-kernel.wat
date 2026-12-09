;; Hand-written WebAssembly Text (WAT) Rim-Spires deterministic sector scanner & GPU instance
;; packer for @arcward/render (`rim-spires`, #736).
;;
;; Strictly <= 4,096 bytes compiled, static 1-page (65,536 B, zero memory.grow) linear memory,
;; and zero WASM imports so `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod, {})`
;; run synchronously on main threads, Web Workers, and Node without async APIs.
;;
;; Memory layout (1 static page = 65,536 bytes, MAX_INSTANCES = 128, FLOATS = 16):
;;   0     ..   127 : PALETTES[4][4] (f64: r, g, b, pad)
;;   128   ..   135 : OUT_COUNTS[2] (i32: spinwardCount, antispinwardCount)
;;   256   ..  8447 : OUT_INSTANCES[128 * 16] (f32: 8,192 B)

(module
  (memory (export "mem") 1)

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (f64.lt (local.get $v) (local.get $lo))
      (then (return (local.get $lo))))
    (if (f64.gt (local.get $v) (local.get $hi))
      (then (return (local.get $hi))))
    (f64.add (local.get $v) (f64.const 0.0)))

  (func $floorModC (param $x f64) (param $C f64) (result f64)
    (local $r f64)
    (local.set $r (local.get $x))
    (block $negDone
      (loop $negLp
        (br_if $negDone (f64.ge (local.get $r) (f64.const 0.0)))
        (local.set $r (f64.add (local.get $r) (local.get $C)))
        (br $negLp)))
    (block $posDone
      (loop $posLp
        (br_if $posDone (f64.lt (local.get $r) (local.get $C)))
        (local.set $r (f64.sub (local.get $r) (local.get $C)))
        (br $posLp)))
    (f64.add (local.get $r) (f64.const 0.0)))

  (func $hashCell (param $seedU32 i32) (param $sideBit i32) (param $cs i32) (param $salt i32) (result i32)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.xor
            (local.get $seedU32)
            (i32.mul (local.get $sideBit) (i32.const -1640531535)))
          (i32.mul (local.get $cs) (i32.const -2048144777)))
        (i32.mul (local.get $salt) (i32.const -1028477379))))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x2c1b3c6d)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 12))) (i32.const 0x297a2d39)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))))

  (func $toUnit (param $h i32) (result f64)
    (f64.div (f64.convert_i32_u (local.get $h)) (f64.const 4294967296.0)))

  ;; Scans spinward (+W/2) and antispinward (-W/2) rim sectors in frustum-culled order,
  ;; packs up to `$maxInstances` (<= 128) instances at byte offset 256, writes spinwardCount
  ;; & antispinwardCount at byte offsets 128 & 132, and returns `totalCount`.
  (func (export "packSpires")
    (param $C f64)
    (param $halfW f64)
    (param $rimH f64)
    (param $cellsAroundF f64)
    (param $actualCellS f64)
    (param $spanCells i32)
    (param $airThickM f64)
    (param $hasClouds i32)
    (param $baseCloudAlpha f64)
    (param $baseInwardDepthM f64)
    (param $hazeDistRefM f64)
    (param $seedU32 i32)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camCellSF f64)
    (param $fwdS f64)
    (param $fwdU f64)
    (param $coneCos f64)
    (param $closeKeepSq f64)
    (param $maxInstances i32)
    (result i32)

    (local $cellsAround i64)
    (local $camCellS i64)
    (local $halfC f64)
    (local $evenSkip i32)
    (local $firstSide i32)
    (local $sideIdx i32)
    (local $side i32)
    (local $sideBit i32)
    (local $sideSign f64)
    (local $duWall f64)
    (local $dsCell i32)
    (local $cs i64)
    (local $csI i32)
    (local $jitter f64)
    (local $centerS f64)
    (local $cTs0 f64)
    (local $cS f64)
    (local $ds f64)
    (local $horizSq f64)
    (local $hVar f64)
    (local $spireVar f64)
    (local $depthVar f64)
    (local $cloudVar f64)
    (local $phaseVar f64)
    (local $palHash i32)
    (local $pBase i32)
    (local $buttressH f64)
    (local $maxSpireRatio f64)
    (local $minSpireRatio f64)
    (local $spireHFrac f64)
    (local $inwardDepthM f64)
    (local $airFrac f64)
    (local $cloudShelfFrac f64)
    (local $cloudAlpha f64)
    (local $snowLineFrac f64)
    (local $tintVar f64)
    (local $count i32)
    (local $spinCount i32)
    (local $antiCount i32)
    (local $o i32)

    (local.set $cellsAround (i64.trunc_f64_s (local.get $cellsAroundF)))
    (local.set $camCellS (i64.trunc_f64_s (local.get $camCellSF)))
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (local.set $evenSkip
      (i32.and
        (i64.eqz (i64.rem_s (local.get $cellsAround) (i64.const 2)))
        (i64.eq (i64.mul (i64.extend_i32_s (local.get $spanCells)) (i64.const 2)) (local.get $cellsAround))))
    (local.set $firstSide (select (i32.const 1) (i32.const -1) (f64.ge (local.get $camU) (f64.const 0.0))))

    (local.set $count (i32.const 0))
    (local.set $spinCount (i32.const 0))
    (local.set $antiCount (i32.const 0))
    (local.set $sideIdx (i32.const 0))

    (block $sideDone
      (loop $sideLp
        (br_if $sideDone
          (i32.or (i32.ge_s (local.get $sideIdx) (i32.const 2)) (i32.ge_s (local.get $count) (local.get $maxInstances))))
        (local.set $side
          (select (local.get $firstSide) (i32.sub (i32.const 0) (local.get $firstSide)) (i32.eqz (local.get $sideIdx))))
        (local.set $sideBit (select (i32.const 1) (i32.const 2) (i32.gt_s (local.get $side) (i32.const 0))))
        (local.set $duWall (f64.sub (f64.mul (f64.convert_i32_s (local.get $side)) (local.get $halfW)) (local.get $camU)))
        (local.set $sideSign (f64.convert_i32_s (i32.sub (i32.const 0) (local.get $side))))

        (local.set $dsCell (i32.sub (i32.const 0) (local.get $spanCells)))
        (block $cellDone
          (loop $cellLp
            (br_if $cellDone
              (i32.or (i32.gt_s (local.get $dsCell) (local.get $spanCells)) (i32.ge_s (local.get $count) (local.get $maxInstances))))

            (block $cont
              (if (i32.and (local.get $evenSkip) (i32.eq (local.get $dsCell) (local.get $spanCells)))
                (then (br $cont)))

              (local.set $cs
                (i64.rem_s
                  (i64.add
                    (i64.rem_s
                      (i64.add (local.get $camCellS) (i64.extend_i32_s (local.get $dsCell)))
                      (local.get $cellsAround))
                    (local.get $cellsAround))
                  (local.get $cellsAround)))
              (local.set $csI (i32.wrap_i64 (local.get $cs)))

              (local.set $jitter
                (f64.mul
                  (f64.sub (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 17))) (f64.const 0.5))
                  (f64.const 0.16)))
              (local.set $centerS
                (call $floorModC
                  (f64.mul (f64.add (f64.add (f64.convert_i64_s (local.get $cs)) (f64.const 0.5)) (local.get $jitter)) (local.get $actualCellS))
                  (local.get $C)))
              (local.set $cTs0 (f64.floor (f64.div (local.get $centerS) (f64.const 64.0))))
              (local.set $cS (f64.sub (local.get $centerS) (f64.mul (local.get $cTs0) (f64.const 64.0))))

              (local.set $ds
                (call $floorModC
                  (f64.add
                    (f64.mul (f64.sub (local.get $cTs0) (local.get $camTs0)) (f64.const 64.0))
                    (f64.sub (local.get $cS) (local.get $camS)))
                  (local.get $C)))
              (if (f64.gt (local.get $ds) (local.get $halfC))
                (then (local.set $ds (f64.sub (local.get $ds) (local.get $C)))))
              (local.set $ds (f64.add (local.get $ds) (f64.const 0.0)))

              (local.set $horizSq
                (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $duWall) (local.get $duWall))))
              (if (f64.gt (local.get $horizSq) (local.get $closeKeepSq))
                (then
                  (if
                    (f64.lt
                      (f64.div
                        (f64.add (f64.mul (local.get $ds) (local.get $fwdS)) (f64.mul (local.get $duWall) (local.get $fwdU)))
                        (f64.sqrt (local.get $horizSq)))
                      (local.get $coneCos))
                    (then (br $cont)))))

              (local.set $hVar (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 31))))
              (local.set $spireVar (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 53))))
              (local.set $depthVar (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 71))))
              (local.set $cloudVar (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 97))))
              (local.set $phaseVar (call $toUnit (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 113))))
              (local.set $palHash (call $hashCell (local.get $seedU32) (local.get $sideBit) (local.get $csI) (i32.const 139)))
              (local.set $pBase (i32.shl (i32.and (local.get $palHash) (i32.const 3)) (i32.const 5)))

              (local.set $buttressH
                (f64.mul (local.get $rimH) (f64.add (f64.const 0.9) (f64.mul (f64.const 0.1) (local.get $hVar)))))
              (local.set $maxSpireRatio
                (f64.min (f64.const 0.92)
                  (f64.max (f64.const 0.54)
                    (f64.div (f64.mul (local.get $airThickM) (f64.const 2.4)) (local.get $buttressH)))))
              (local.set $minSpireRatio (f64.min (f64.sub (local.get $maxSpireRatio) (f64.const 0.12)) (f64.const 0.44)))
              (local.set $spireHFrac
                (call $clamp
                  (f64.add (local.get $minSpireRatio) (f64.mul (f64.sub (local.get $maxSpireRatio) (local.get $minSpireRatio)) (local.get $spireVar)))
                  (f64.const 0.38)
                  (f64.const 0.92)))
              (local.set $inwardDepthM
                (f64.mul (local.get $baseInwardDepthM) (f64.add (f64.const 0.78) (f64.mul (f64.const 0.44) (local.get $depthVar)))))

              (if (local.get $hasClouds)
                (then
                  (local.set $airFrac
                    (call $clamp (f64.div (local.get $airThickM) (local.get $buttressH)) (f64.const 0.08) (f64.const 0.92)))
                  (local.set $cloudShelfFrac
                    (call $clamp
                      (f64.min
                        (f64.mul (local.get $spireHFrac) (f64.const 0.84))
                        (f64.mul (local.get $airFrac) (f64.add (f64.const 0.58) (f64.mul (f64.const 0.28) (local.get $cloudVar)))))
                      (f64.const 0.18)
                      (f64.const 0.74)))
                  (local.set $cloudAlpha
                    (f64.mul (local.get $baseCloudAlpha) (f64.add (f64.const 0.65) (f64.mul (f64.const 0.35) (local.get $cloudVar))))))
                (else
                  (local.set $cloudShelfFrac (f64.const 0.0))
                  (local.set $cloudAlpha (f64.const 0.0))))

              (local.set $snowLineFrac
                (call $clamp
                  (f64.add (f64.const 0.46) (f64.mul (f64.const 0.22) (f64.sub (f64.const 1.0) (local.get $spireVar))))
                  (f64.const 0.42)
                  (f64.const 0.72)))
              (local.set $tintVar (f64.add (f64.const 0.88) (f64.mul (f64.const 0.24) (local.get $phaseVar))))

              (local.set $o (i32.shl (local.get $count) (i32.const 6)))
              (f32.store offset=256 (local.get $o) (f32.demote_f64 (local.get $ds)))
              (f32.store offset=260 (local.get $o) (f32.demote_f64 (local.get $duWall)))
              (f32.store offset=264 (local.get $o) (f32.const 0.0))
              (f32.store offset=268 (local.get $o) (f32.demote_f64 (local.get $actualCellS)))

              (f32.store offset=272 (local.get $o) (f32.demote_f64 (local.get $inwardDepthM)))
              (f32.store offset=276 (local.get $o) (f32.demote_f64 (local.get $buttressH)))
              (f32.store offset=280 (local.get $o) (f32.demote_f64 (local.get $spireHFrac)))
              (f32.store offset=284 (local.get $o) (f32.demote_f64 (local.get $sideSign)))

              (f32.store offset=288 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=0 (local.get $pBase)) (local.get $tintVar))))
              (f32.store offset=292 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=8 (local.get $pBase)) (local.get $tintVar))))
              (f32.store offset=296 (local.get $o) (f32.demote_f64 (f64.mul (f64.load offset=16 (local.get $pBase)) (local.get $tintVar))))
              (f32.store offset=300 (local.get $o) (f32.demote_f64 (local.get $phaseVar)))

              (f32.store offset=304 (local.get $o) (f32.demote_f64 (local.get $cloudShelfFrac)))
              (f32.store offset=308 (local.get $o) (f32.demote_f64 (local.get $cloudAlpha)))
              (f32.store offset=312 (local.get $o) (f32.demote_f64 (local.get $hazeDistRefM)))
              (f32.store offset=316 (local.get $o) (f32.demote_f64 (local.get $snowLineFrac)))

              (local.set $count (i32.add (local.get $count) (i32.const 1)))
              (if (i32.gt_s (local.get $side) (i32.const 0))
                (then (local.set $spinCount (i32.add (local.get $spinCount) (i32.const 1))))
                (else (local.set $antiCount (i32.add (local.get $antiCount) (i32.const 1))))))

            (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
            (br $cellLp)))
        (local.set $sideIdx (i32.add (local.get $sideIdx) (i32.const 1)))
        (br $sideLp)))

    (i32.store offset=128 (i32.const 0) (local.get $spinCount))
    (i32.store offset=132 (i32.const 0) (local.get $antiCount))
    (local.get $count))
)

;; Zero-import <= 4,096 B WAT/WASM kernel for @arcward/render coastal-surf shoreline
;; probing and instance packing (`packages/render/src/coastal-surf/placement.ts`, Refs #736).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   64..583      f64[65]   static 13 rotated waves (matching terrain/synthetic WAVES)
;;   608..703     f64[12]   params: camS, camU, C, cellSizeS, halfWidth, terrainHalfW, rimPeak, viewH, altFade
;;   704..735     i32[8]    iparams: centerCellS, centerCellU, cellCountS, bandPairs, seed32, anchorCount, instCount
;;   1024..1791   f64[96]   anchorDist2[0..95]
;;   2048..8959   f64[864]  anchors[0..95] x 9 fields (72 B stride)
;;   9216..18431  f32[2304] outInstances[0..191] x 12 f32 (48 B stride)

(module
  (memory (export "mem") 1 1)

  ;; 13 rotated wave definitions matching packages/render/src/terrain/synthetic.ts WAVES
  (data (i32.const 64)  "\00\00\00\00\00\00\f0\3f\d7\a3\70\3d\0a\d7\e3\3f\3b\fc\35\21\67\32\0b\41\00\00\00\00\00\00\64\40\ea\4b\e7\cc\43\85\ac\3f")
  (data (i32.const 104) "\00\00\00\00\00\00\00\40\33\33\33\33\33\33\f7\bf\64\20\1c\29\54\e8\f9\40\00\00\00\00\00\40\60\40\5d\29\91\45\b5\68\c6\3f")
  (data (i32.const 144) "\00\00\00\00\00\00\10\40\33\33\33\33\33\33\07\40\64\20\1c\29\54\e8\e9\40\00\00\00\00\00\c0\62\40\93\01\83\7b\16\eb\d6\3f")
  (data (i32.const 184) "\00\00\00\00\00\00\22\40\9a\99\99\99\99\99\19\c0\f0\cf\a2\d5\52\2e\d7\40\00\00\00\00\00\c0\5c\40\c4\ac\ae\a4\c8\8e\be\3f")
  (data (i32.const 224) "\00\00\00\00\00\00\33\40\66\66\66\66\66\66\2c\40\ee\06\32\0c\cb\95\c5\40\00\00\00\00\00\c0\52\40\16\18\e6\01\6e\5a\d3\3f")
  (data (i32.const 264) "\00\00\00\00\00\80\44\40\00\00\00\00\00\80\3b\c0\00\86\1a\7b\f1\bd\b4\40\00\00\00\00\00\00\4d\40\ea\4b\e7\cc\43\85\dc\3f")
  (data (i32.const 304) "\00\00\00\00\00\40\56\40\66\66\66\66\66\a6\4e\40\4d\bb\6a\e5\76\f3\a2\40\00\00\00\00\00\00\42\40\83\c8\c9\6d\30\5f\b4\3f")
  (data (i32.const 344) "\00\00\00\00\00\20\68\40\66\66\66\66\66\76\60\c0\49\84\a1\fb\bd\87\91\40\00\00\00\00\00\00\34\40\cf\06\3b\be\26\4c\d0\3f")
  (data (i32.const 384) "\00\00\00\00\00\90\79\40\9a\99\99\99\99\b1\71\40\1b\fd\99\2b\0f\78\80\40\00\00\00\00\00\00\24\40\a4\3a\3c\89\fc\76\d9\3f")
  (data (i32.const 424) "\00\00\00\00\00\88\8b\40\66\66\66\66\66\fa\82\c0\ef\0c\b9\f3\90\9f\6e\40\66\66\66\66\66\66\12\40\a9\67\02\96\ab\55\c2\3f")
  (data (i32.const 464) "\00\00\00\00\00\54\9d\40\9a\99\99\99\99\57\94\40\33\7d\85\43\8b\b0\5c\40\66\66\66\66\66\66\fe\3f\a9\67\02\96\ab\55\d2\3f")
  (data (i32.const 504) "\00\00\00\00\00\2a\af\40\cd\cc\cc\cc\cc\9e\a5\c0\0c\6c\9c\93\5f\ff\4a\40\00\00\00\00\00\00\e8\3f\cf\06\3b\be\26\4c\b0\3f")
  (data (i32.const 544) "\00\00\00\00\00\ff\bf\40\33\33\33\33\33\33\b6\40\c9\1a\7d\18\68\4b\3a\40\00\00\00\00\00\00\d0\3f\f0\78\ad\d9\f2\63\d5\3f")

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.convert_i32_s (i32.const 0)))
  )

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $a) (f64.mul (f64.floor (f64.div (local.get $a) (local.get $n))) (local.get $n))))
    (if (result f64)
      (i32.or (f64.eq (local.get $r) (f64.convert_i32_s (i32.const 0))) (f64.ge (local.get $r) (local.get $n)))
      (then (f64.convert_i32_s (i32.const 0)))
      (else (local.get $r))
    )
  )

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $C f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $toS) (local.get $fromS)))
    (local.set $half (f64.mul (local.get $C) (f64.promote_f32 (f32.const 0.5))))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.lt (local.get $d) (f64.neg (local.get $half)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (if (result f64) (f64.eq (local.get $d) (f64.convert_i32_s (i32.const 0)))
      (then (f64.convert_i32_s (i32.const 0)))
      (else (local.get $d))
    )
  )

  (func $clamp (param $v f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $lo)))
    )
    (if (f64.le (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (f64.ge (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (if (result f64) (f64.eq (local.get $v) (f64.convert_i32_s (i32.const 0)))
      (then (f64.convert_i32_s (i32.const 0)))
      (else (local.get $v))
    )
  )

  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $e1) (local.get $e0))
      (then
        (return
          (select
            (f64.convert_i32_s (i32.const 1))
            (f64.convert_i32_s (i32.const 0))
            (f64.ge (local.get $x) (local.get $e1))
          )
        )
      )
    )
    (local.set $t
      (call $clamp
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))
        (f64.convert_i32_s (i32.const 0))
        (f64.convert_i32_s (i32.const 1))
      )
    )
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.convert_i32_s (i32.const 3)) (f64.mul (f64.convert_i32_s (i32.const 2)) (local.get $t)))
    )
  )

  (func $isWindowExcl (param $worldS f64) (param $C f64) (param $pairs i32) (result i32)
    (local $sNorm f64)
    (local $phase f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (i32.eqz (f64.gt (local.get $C) (f64.convert_i32_s (i32.const 0)))))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (f64.div (call $floorMod (local.get $worldS) (local.get $C)) (local.get $C)))
    (local.set $phase (call $floorMod (f64.mul (local.get $sNorm) (f64.convert_i32_s (local.get $pairs))) (f64.convert_i32_s (i32.const 1))))
    (i32.or
      (f64.ge (local.get $phase) (f64.const 0.485))
      (f64.le (local.get $phase) (f64.const 0.015))
    )
  )

  ;; Branchless sin(2*pi*t) matching terrain/synthetic-wasm/synthetic-kernel.wat (< 1e-11 max error).
  (func $sinTurns (param $t f64) (result f64)
    (local $r f64) (local $ar f64) (local $x f64) (local $x2 f64)
    (local.set $r (f64.sub (local.get $t) (f64.nearest (local.get $t))))
    (local.set $ar (f64.abs (local.get $r)))
    (local.set $r
      (select
        (f64.copysign (f64.sub (f64.promote_f32 (f32.const 0.5)) (local.get $ar)) (local.get $r))
        (local.get $r)
        (f64.gt (local.get $ar) (f64.promote_f32 (f32.const 0.25)))
      )
    )
    (local.set $x (f64.mul (local.get $r) (f64.const 6.283185307179586)))
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
      (f64.add
        (f64.convert_i32_s (i32.const 1))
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
                            (f64.mul
                              (local.get $x2)
                              (f64.add
                                (f64.const 1.6059043836821613e-10)
                                (f64.mul (local.get $x2) (f64.const -7.647163731819816e-13))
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
    )
  )

  ;; Evaluates raw analytic height matching sampleWorldHeight(syntheticHeightRaw, ring, worldS, uM).
  (func $evalSyntheticHeight (param $worldS f64) (param $uM f64) (param $C f64) (param $halfW f64) (param $rimPeak f64) (result f64)
    (local $wrappedS f64)
    (local $ts0 f64)
    (local $localS f64)
    (local $carry f64)
    (local $wrappedT f64)
    (local $sNorm f64)
    (local $uNorm f64)
    (local $sw f64)
    (local $uw f64)
    (local $h f64)
    (local $i i32)
    (local $off i32)
    (local $s f64)
    (local $amp f64)
    (local $rimFrac f64)
    (local $rim f64)

    (local.set $wrappedS (call $floorMod (local.get $worldS) (local.get $C)))
    (local.set $ts0 (f64.floor (f64.mul (local.get $wrappedS) (f64.promote_f32 (f32.const 0.015625)))))
    (local.set $localS (f64.sub (local.get $wrappedS) (f64.mul (local.get $ts0) (f64.convert_i32_s (i32.const 64)))))

    (local.set $carry (f64.floor (f64.mul (local.get $localS) (f64.promote_f32 (f32.const 0.015625)))))
    (local.set $localS (f64.sub (local.get $localS) (f64.mul (local.get $carry) (f64.convert_i32_s (i32.const 64)))))
    (local.set $wrappedT (f64.add (local.get $ts0) (local.get $carry)))
    (local.set $wrappedT
      (f64.sub
        (local.get $wrappedT)
        (f64.mul (f64.floor (f64.mul (local.get $wrappedT) (f64.promote_f32 (f32.const 0.000244140625)))) (f64.convert_i32_s (i32.const 4096)))
      )
    )
    (if (f64.ge (local.get $wrappedT) (f64.convert_i32_s (i32.const 4096)))
      (then (local.set $wrappedT (f64.convert_i32_s (i32.const 0))))
    )

    (local.set $sNorm
      (f64.mul
        (f64.add (f64.mul (local.get $wrappedT) (f64.convert_i32_s (i32.const 64))) (local.get $localS))
        (f64.promote_f32 (f32.const 0.000003814697265625))
      )
    )
    (local.set $uNorm (f64.mul (local.get $uM) (f64.promote_f32 (f32.const 0.000003814697265625))))

    (local.set $sw
      (f64.add
        (local.get $sNorm)
        (f64.mul
          (f64.const 0.008)
          (call $sinTurns
            (f64.add
              (f64.add
                (f64.add (local.get $sNorm) (local.get $sNorm))
                (f64.mul (f64.const 1.3) (local.get $uNorm))
              )
              (f64.const 0.0954929658551372)
            )
          )
        )
      )
    )
    (local.set $uw
      (f64.add
        (local.get $uNorm)
        (f64.mul
          (f64.const 0.008)
          (call $sinTurns
            (f64.add
              (f64.sub
                (f64.mul (f64.const 1.7) (local.get $uNorm))
                (f64.add (local.get $sNorm) (local.get $sNorm))
              )
              (f64.const 0.47281692032865347)
            )
          )
        )
      )
    )

    (local.set $h (f64.convert_i32_s (i32.const 55)))
    (local.set $i (i32.const 0))
    (loop $W
      (local.set $off (i32.add (i32.const 64) (i32.mul (local.get $i) (i32.const 40))))
      (local.set $amp (f64.load offset=24 (local.get $off)))
      (local.set $s
        (call $sinTurns
          (f64.add
            (f64.add
              (f64.mul (f64.load (local.get $off)) (local.get $sw))
              (f64.mul (f64.load offset=8 (local.get $off)) (local.get $uw))
            )
            (f64.load offset=32 (local.get $off))
          )
        )
      )
      (if (i32.and (i32.shr_u (i32.const 748) (local.get $i)) (i32.const 1))
        (then
          (local.set $h
            (f64.add
              (local.get $h)
              (f64.mul
                (local.get $amp)
                (f64.sub
                  (f64.mul
                    (f64.sub
                      (f64.convert_i32_s (i32.const 1))
                      (f64.sqrt (f64.add (f64.mul (local.get $s) (local.get $s)) (f64.const 0.04)))
                    )
                    (f64.const 1.4)
                  )
                  (f64.const 0.45)
                )
              )
            )
          )
        )
        (else
          (local.set $h (f64.add (local.get $h) (f64.mul (local.get $amp) (local.get $s))))
        )
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (if (i32.lt_s (local.get $i) (i32.const 13)) (then (br $W)))
    )

    (if (f64.gt (local.get $halfW) (f64.convert_i32_s (i32.const 0)))
      (then
        (local.set $rimFrac (f64.div (f64.abs (local.get $uM)) (local.get $halfW)))
        (if (f64.gt (local.get $rimFrac) (f64.const 0.72))
          (then
            (local.set $rim (call $smoothstep (f64.const 0.72) (f64.convert_i32_s (i32.const 1)) (local.get $rimFrac)))
            (local.set $h (f64.add (local.get $h) (f64.mul (f64.mul (local.get $rim) (local.get $rim)) (local.get $rimPeak))))
          )
        )
      )
    )
    (local.get $h)
  )

  (func $hashCell01 (param $seed32 i32) (param $cs i32) (param $cu i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (local.get $seed32)
          (i32.mul (local.get $cs) (i32.const 0x27d4eb2d))
        )
        (i32.mul (local.get $cu) (i32.const 0x165667b1))
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 15))) (i32.const 0x85ebca6b)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae35)))
    (f64.mul (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))) (f64.promote_f32 (f32.const 2.3283064365386963e-10)))
  )

  ;; Scans 31x31 shoreline probe grid using embedded analytic terrain matching `syntheticHeightRaw`,
  ;; populating anchorDist2[0..count-1] & anchors[0..count*9-1] in 1-page memory and returning anchorCount.
  (func (export "scanSyntheticShoreline") (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $C f64)
    (local $cellSizeS f64)
    (local $halfWidth f64)
    (local $terrainHalfW f64)
    (local $rimPeak f64)
    (local $halfStepS f64)
    (local $halfStepU f64)
    (local $maxRange2 f64)
    (local $centerCellS i32)
    (local $centerCellU i32)
    (local $cellCountS i32)
    (local $bandPairs i32)
    (local $seed32 i32)
    (local $count i32)
    (local $dcs i32)
    (local $dcu i32)
    (local $wrappedCs i32)
    (local $cu i32)
    (local $cellCenterS f64)
    (local $cellCenterU f64)
    (local $ds f64)
    (local $du f64)
    (local $dist2 f64)
    (local $hC f64)
    (local $hPs f64)
    (local $hMs f64)
    (local $hPu f64)
    (local $hMu f64)
    (local $minH f64)
    (local $maxH f64)
    (local $gradS f64)
    (local $gradU f64)
    (local $gradLen f64)
    (local $dirS f64)
    (local $dirU f64)
    (local $shiftM f64)
    (local $anchorS f64)
    (local $anchorU f64)
    (local $insertAt i32)
    (local $k i32)
    (local $dstOff i32)
    (local $srcOff i32)
    (local $slopeNorm f64)
    (local $phaseSeed f64)
    (local $steepness f64)
    (local $lim f64)

    (local.set $camS (f64.load offset=608 (i32.const 0)))
    (local.set $camU (f64.load offset=616 (i32.const 0)))
    (local.set $C (f64.load offset=624 (i32.const 0)))
    (local.set $cellSizeS (f64.load offset=632 (i32.const 0)))
    (local.set $halfWidth (f64.load offset=640 (i32.const 0)))
    (local.set $terrainHalfW (f64.load offset=648 (i32.const 0)))
    (local.set $rimPeak (f64.load offset=656 (i32.const 0)))
    (local.set $halfStepS (f64.mul (local.get $cellSizeS) (f64.const 0.52)))
    (local.set $halfStepU (f64.const 24.96))
    (local.set $maxRange2 (f64.convert_i32_s (i32.const 518400))) ;; 720 * 720

    (local.set $centerCellS (i32.load offset=704 (i32.const 0)))
    (local.set $centerCellU (i32.load offset=708 (i32.const 0)))
    (local.set $cellCountS (i32.load offset=712 (i32.const 0)))
    (local.set $bandPairs (i32.load offset=716 (i32.const 0)))
    (local.set $seed32 (i32.load offset=720 (i32.const 0)))
    (local.set $count (i32.const 0))

    (local.set $dcs (i32.const -15))
    (loop $L_S
      (local.set $wrappedCs (i32.rem_s (i32.add (local.get $centerCellS) (local.get $dcs)) (local.get $cellCountS)))
      (if (i32.lt_s (local.get $wrappedCs) (i32.const 0))
        (then (local.set $wrappedCs (i32.add (local.get $wrappedCs) (local.get $cellCountS))))
      )
      (local.set $cellCenterS
        (call $floorMod
          (f64.mul (f64.add (f64.convert_i32_s (local.get $wrappedCs)) (f64.promote_f32 (f32.const 0.5))) (local.get $cellSizeS))
          (local.get $C)
        )
      )
      (if (i32.eqz (call $isWindowExcl (local.get $cellCenterS) (local.get $C) (local.get $bandPairs)))
        (then
          (local.set $dcu (i32.const -15))
          (loop $L_U
            (block $contU
              (local.set $cu (i32.add (local.get $centerCellU) (local.get $dcu)))
              (local.set $cellCenterU
                (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.promote_f32 (f32.const 0.5))) (f64.convert_i32_s (i32.const 48)))
              )
              (if (i32.and (f64.gt (local.get $halfWidth) (f64.convert_i32_s (i32.const 0))) (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $halfWidth)))
                (then (br $contU))
              )
              (local.set $ds (call $wrapDeltaS (local.get $camS) (local.get $cellCenterS) (local.get $C)))
              (local.set $du (f64.sub (local.get $cellCenterU) (local.get $camU)))
              (br_if $contU (f64.gt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))) (local.get $maxRange2)))

              (local.set $hC (call $evalSyntheticHeight (local.get $cellCenterS) (local.get $cellCenterU) (local.get $C) (local.get $terrainHalfW) (local.get $rimPeak)))
              (br_if $contU (i32.or (i32.eqz (call $isFinite (local.get $hC))) (i32.or (f64.lt (local.get $hC) (f64.convert_i32_s (i32.const -28))) (f64.gt (local.get $hC) (f64.convert_i32_s (i32.const 36))))))

              (local.set $hPs (call $evalSyntheticHeight (f64.add (local.get $cellCenterS) (local.get $halfStepS)) (local.get $cellCenterU) (local.get $C) (local.get $terrainHalfW) (local.get $rimPeak)))
              (local.set $hMs (call $evalSyntheticHeight (f64.sub (local.get $cellCenterS) (local.get $halfStepS)) (local.get $cellCenterU) (local.get $C) (local.get $terrainHalfW) (local.get $rimPeak)))
              (local.set $hPu (call $evalSyntheticHeight (local.get $cellCenterS) (f64.add (local.get $cellCenterU) (local.get $halfStepU)) (local.get $C) (local.get $terrainHalfW) (local.get $rimPeak)))
              (local.set $hMu (call $evalSyntheticHeight (local.get $cellCenterS) (f64.sub (local.get $cellCenterU) (local.get $halfStepU)) (local.get $C) (local.get $terrainHalfW) (local.get $rimPeak)))
              (br_if $contU
                (i32.or
                  (i32.or (i32.eqz (call $isFinite (local.get $hPs))) (i32.eqz (call $isFinite (local.get $hMs))))
                  (i32.or (i32.eqz (call $isFinite (local.get $hPu))) (i32.eqz (call $isFinite (local.get $hMu))))
                )
              )

              (local.set $minH (f64.min (f64.min (local.get $hC) (local.get $hPs)) (f64.min (local.get $hMs) (f64.min (local.get $hPu) (local.get $hMu)))))
              (local.set $maxH (f64.max (f64.max (local.get $hC) (local.get $hPs)) (f64.max (local.get $hMs) (f64.max (local.get $hPu) (local.get $hMu)))))
              (br_if $contU (i32.or (f64.ge (local.get $minH) (f64.const -0.05)) (f64.le (local.get $maxH) (f64.const 0.05))))

              (local.set $gradS (f64.div (f64.sub (local.get $hPs) (local.get $hMs)) (f64.add (local.get $halfStepS) (local.get $halfStepS))))
              (local.set $gradU (f64.div (f64.sub (local.get $hPu) (local.get $hMu)) (f64.add (local.get $halfStepU) (local.get $halfStepU))))
              (local.set $gradLen (f64.sqrt (f64.add (f64.mul (local.get $gradS) (local.get $gradS)) (f64.mul (local.get $gradU) (local.get $gradU)))))
              (br_if $contU (i32.or (i32.eqz (call $isFinite (local.get $gradLen))) (f64.le (local.get $gradLen) (f64.const 1e-4))))

              (local.set $dirS (f64.div (local.get $gradS) (local.get $gradLen)))
              (local.set $dirU (f64.div (local.get $gradU) (local.get $gradLen)))
              (local.set $lim (f64.mul (local.get $halfStepS) (f64.const 0.9)))
              (local.set $shiftM (call $clamp (f64.div (f64.neg (local.get $hC)) (local.get $gradLen)) (f64.neg (local.get $lim)) (local.get $lim)))
              (local.set $anchorS (call $floorMod (f64.add (local.get $cellCenterS) (f64.mul (local.get $dirS) (local.get $shiftM))) (local.get $C)))
              (local.set $anchorU (f64.add (local.get $cellCenterU) (f64.mul (local.get $dirU) (local.get $shiftM))))
              (br_if $contU (call $isWindowExcl (local.get $anchorS) (local.get $C) (local.get $bandPairs)))

              (local.set $ds (call $wrapDeltaS (local.get $camS) (local.get $anchorS) (local.get $C)))
              (local.set $du (f64.sub (local.get $anchorU) (local.get $camU)))
              (local.set $dist2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
              (br_if $contU (i32.or (i32.eqz (call $isFinite (local.get $dist2))) (f64.gt (local.get $dist2) (local.get $maxRange2))))

              (local.set $insertAt (local.get $count))
              (if (i32.lt_s (local.get $count) (i32.const 96))
                (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
                (else
                  (br_if $contU (f64.ge (local.get $dist2) (f64.load offset=1784 (i32.const 0)))) ;; anchorDist2[95] = 1024 + 95*8 = 1784
                  (local.set $insertAt (i32.const 95))
                )
              )

              (block $doneShift
                (loop $L_SHIFT
                  (br_if $doneShift (i32.le_s (local.get $insertAt) (i32.const 0)))
                  (local.set $k (i32.sub (local.get $insertAt) (i32.const 1)))
                  (local.set $lim (f64.load offset=1024 (i32.shl (local.get $k) (i32.const 3))))
                  (br_if $doneShift (f64.ge (local.get $dist2) (local.get $lim)))
                  (f64.store offset=1024 (i32.shl (local.get $insertAt) (i32.const 3)) (local.get $lim))
                  (local.set $dstOff (i32.add (i32.const 2048) (i32.mul (local.get $insertAt) (i32.const 72))))
                  (local.set $srcOff (i32.add (i32.const 2048) (i32.mul (local.get $k) (i32.const 72))))
                  (memory.copy (local.get $dstOff) (local.get $srcOff) (i32.const 72))
                  (local.set $insertAt (local.get $k))
                  (br $L_SHIFT)
                )
              )

              (local.set $slopeNorm (call $clamp (local.get $gradLen) (f64.const 0.02) (f64.const 0.9)))
              (local.set $phaseSeed (call $hashCell01 (local.get $seed32) (local.get $wrappedCs) (local.get $cu)))
              (local.set $steepness (call $smoothstep (f64.const 0.06) (f64.const 0.35) (local.get $slopeNorm)))

              (f64.store offset=1024 (i32.shl (local.get $insertAt) (i32.const 3)) (local.get $dist2))
              (local.set $dstOff (i32.add (i32.const 2048) (i32.mul (local.get $insertAt) (i32.const 72))))
              (f64.store offset=0  (local.get $dstOff) (local.get $anchorS))
              (f64.store offset=8  (local.get $dstOff) (local.get $anchorU))
              (f64.store offset=16 (local.get $dstOff) (local.get $dirS))
              (f64.store offset=24 (local.get $dstOff) (local.get $dirU))
              (f64.store offset=32 (local.get $dstOff) (f64.add (f64.convert_i32_s (i32.const 30)) (f64.mul (local.get $phaseSeed) (f64.convert_i32_s (i32.const 10)))))
              (f64.store offset=40 (local.get $dstOff) (f64.sub (f64.convert_i32_s (i32.const 25)) (f64.mul (local.get $steepness) (f64.convert_i32_s (i32.const 11)))))
              (f64.store offset=48 (local.get $dstOff) (f64.add (f64.const 4.2) (f64.mul (local.get $steepness) (f64.const 6.5))))
              (f64.store offset=56 (local.get $dstOff) (f64.add (f64.const 0.65) (f64.mul (local.get $steepness) (f64.const 0.55))))
              (f64.store offset=64 (local.get $dstOff) (local.get $phaseSeed))
            )
            (local.set $dcu (i32.add (local.get $dcu) (i32.const 1)))
            (br_if $L_U (i32.le_s (local.get $dcu) (i32.const 15)))
          )
        )
      )
      (local.set $dcs (i32.add (local.get $dcs) (i32.const 1)))
      (br_if $L_S (i32.le_s (local.get $dcs) (i32.const 15)))
    )

    (i32.store offset=724 (i32.const 0) (local.get $count))
    (local.get $count)
  )

  ;; Packs up to 96 cached shoreline anchors -> up to 192 f32 instances (surf ribbon + spray plume)
  ;; into outInstances (offset 9216, 48 B per instance), returning instCount.
  (func (export "packInstances") (param $anchorCount i32) (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $C f64)
    (local $dh f64)
    (local $altFade f64)
    (local $i i32)
    (local $instCount i32)
    (local $aOff i32)
    (local $oOff i32)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $distFade f64)
    (local $halfLen f64)
    (local $dirS f32)
    (local $dirU f32)
    (local $waveWidth f64)
    (local $sprayH f32)
    (local $slopeInt f32)
    (local $phaseSeed f32)
    (local $dsF f32)
    (local $duF f32)
    (local $distFadeF f32)

    (if (i32.le_s (local.get $anchorCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $anchorCount) (i32.const 96)) (then (local.set $anchorCount (i32.const 96))))

    (local.set $camS (f64.load offset=608 (i32.const 0)))
    (local.set $camU (f64.load offset=616 (i32.const 0)))
    (local.set $C (f64.load offset=624 (i32.const 0)))
    (local.set $dh (f64.neg (f64.load offset=664 (i32.const 0))))
    (local.set $altFade (f64.load offset=672 (i32.const 0)))

    (local.set $i (i32.const 0))
    (local.set $instCount (i32.const 0))
    (loop $L
      (block $skip
        (local.set $aOff (i32.add (i32.const 2048) (i32.mul (local.get $i) (i32.const 72))))
        (local.set $ds (call $wrapDeltaS (local.get $camS) (f64.load offset=0 (local.get $aOff)) (local.get $C)))
        (local.set $du (f64.sub (f64.load offset=8 (local.get $aOff)) (local.get $camU)))
        (local.set $dist (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
        (br_if $skip (i32.or (i32.eqz (call $isFinite (local.get $dist))) (f64.gt (local.get $dist) (f64.convert_i32_s (i32.const 720)))))

        (local.set $distFade
          (f64.mul
            (f64.sub
              (f64.convert_i32_s (i32.const 1))
              (call $smoothstep (f64.convert_i32_s (i32.const 480)) (f64.convert_i32_s (i32.const 720)) (local.get $dist))
            )
            (local.get $altFade)
          )
        )
        (br_if $skip (f64.le (local.get $distFade) (f64.const 0.01)))

        (local.set $dsF (f32.demote_f64 (local.get $ds)))
        (local.set $duF (f32.demote_f64 (local.get $du)))
        (local.set $dirS (f32.demote_f64 (f64.load offset=16 (local.get $aOff))))
        (local.set $dirU (f32.demote_f64 (f64.load offset=24 (local.get $aOff))))
        (local.set $halfLen (f64.load offset=32 (local.get $aOff)))
        (local.set $waveWidth (f64.load offset=40 (local.get $aOff)))
        (local.set $sprayH (f32.demote_f64 (f64.load offset=48 (local.get $aOff))))
        (local.set $slopeInt (f32.demote_f64 (f64.load offset=56 (local.get $aOff))))
        (local.set $phaseSeed (f32.demote_f64 (f64.load offset=64 (local.get $aOff))))
        (local.set $distFadeF (f32.demote_f64 (local.get $distFade)))

        (local.set $oOff (i32.add (i32.const 9216) (i32.mul (local.get $instCount) (i32.const 48))))
        ;; Instance 0: breaking whitewater surf band (offset 0..44) + Spray plume (offset 48..92)
        (f32.store offset=0  (local.get $oOff) (local.get $dsF))
        (f32.store offset=4  (local.get $oOff) (local.get $duF))
        (f32.store offset=8  (local.get $oOff) (f32.demote_f64 (f64.add (local.get $dh) (f64.const 0.14))))
        (f32.store offset=12 (local.get $oOff) (f32.demote_f64 (local.get $halfLen)))
        (f32.store offset=16 (local.get $oOff) (local.get $dirS))
        (f32.store offset=20 (local.get $oOff) (local.get $dirU))
        (f32.store offset=24 (local.get $oOff) (f32.demote_f64 (local.get $waveWidth)))
        (f32.store offset=28 (local.get $oOff) (local.get $phaseSeed))
        (f32.store offset=32 (local.get $oOff) (local.get $sprayH))
        (f32.store offset=36 (local.get $oOff) (local.get $slopeInt))
        (f32.store offset=40 (local.get $oOff) (f32.const 0.0))
        (f32.store offset=44 (local.get $oOff) (local.get $distFadeF))

        (f32.store offset=48 (local.get $oOff) (local.get $dsF))
        (f32.store offset=52 (local.get $oOff) (local.get $duF))
        (f32.store offset=56 (local.get $oOff) (f32.demote_f64 (f64.add (local.get $dh) (f64.const 0.05))))
        (f32.store offset=60 (local.get $oOff) (f32.demote_f64 (f64.mul (local.get $halfLen) (f64.const 0.92))))
        (f32.store offset=64 (local.get $oOff) (local.get $dirS))
        (f32.store offset=68 (local.get $oOff) (local.get $dirU))
        (f32.store offset=72 (local.get $oOff) (f32.demote_f64 (f64.mul (local.get $waveWidth) (f64.const 0.7))))
        (f32.store offset=76 (local.get $oOff) (local.get $phaseSeed))
        (f32.store offset=80 (local.get $oOff) (local.get $sprayH))
        (f32.store offset=84 (local.get $oOff) (local.get $slopeInt))
        (f32.store offset=88 (local.get $oOff) (f32.const 1.0))
        (f32.store offset=92 (local.get $oOff) (local.get $distFadeF))

        (local.set $instCount (i32.add (local.get $instCount) (i32.const 2)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $anchorCount)))
    )

    (i32.store offset=728 (i32.const 0) (local.get $instCount))
    (local.get $instCount)
  )
)

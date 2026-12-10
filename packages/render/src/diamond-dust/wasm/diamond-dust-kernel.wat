;; Zero-import <= 4,096 B WAT/WASM kernel for @arcward/render diamond-dust alpine
;; crystal volume rebuild & instance packing (`packages/render/src/diamond-dust/placement.ts`, Refs #736).
;; Static 1-page (64 KiB) linear memory layout (initial=1, max=1, zero growth ops):
;;   64..583      f64[65]   static 13 rotated waves (matching terrain/synthetic WAVES)
;;   608..703     f64[12]   params: wrappedCamS, camU, circ, maxU, terrainHalfW, rimPeak, snowlineM, cachedGroundH
;;   704..735     i32[8]    iparams: cellS, cellU, totalCellsS, bands, seedLo, probes, crystalCount, visible
;;   1024..13311  f64[1536] crystals[0..191] x 8 f64 (64 B stride)
;;   14336..20479 f32[1536] outInstances[0..191] x 8 f32 (32 B stride)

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

  (func $wrapDeltaS (param $fromS f64) (param $toS f64) (param $circ f64) (result f64)
    (local $d f64)
    (local $half f64)
    (local.set $d (f64.sub (local.get $toS) (local.get $fromS)))
    (if (f64.gt (local.get $circ) (f64.convert_i32_s (i32.const 0)))
      (then
        (local.set $half (f64.mul (local.get $circ) (f64.promote_f32 (f32.const 0.5))))
        (local.set $d (f64.sub (call $floorMod (f64.add (local.get $d) (local.get $half)) (local.get $circ)) (local.get $half)))
      )
    )
    (local.get $d)
  )

  (func $isWindowStrip (param $sNorm f64) (param $pairs i32) (result i32)
    (local $f f64)
    (local $p f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (i32.eqz (call $isFinite (local.get $sNorm))))
      (then (return (i32.const 0)))
    )
    (local.set $f (call $floorMod (local.get $sNorm) (f64.convert_i32_s (i32.const 1))))
    (local.set $p (call $floorMod (f64.mul (local.get $f) (f64.convert_i32_s (local.get $pairs))) (f64.convert_i32_s (i32.const 1))))
    (f64.ge (local.get $p) (f64.promote_f32 (f32.const 0.5)))
  )

  (func $isWindowExcl (param $worldS f64) (param $circ f64) (param $pairs i32) (result i32)
    (local $sNorm f64)
    (local $marginNorm f64)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (i32.or (i32.eqz (call $isFinite (local.get $circ))) (f64.le (local.get $circ) (f64.convert_i32_s (i32.const 0)))))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (call $floorMod (f64.div (local.get $worldS) (local.get $circ)) (f64.convert_i32_s (i32.const 1))))
    (local.set $marginNorm
      (f64.add
        (f64.div (f64.convert_i32_s (i32.const 12)) (local.get $circ))
        (f64.div (f64.const 0.015) (f64.convert_i32_s (i32.shl (local.get $pairs) (i32.const 1))))
      )
    )
    (i32.or
      (call $isWindowStrip (local.get $sNorm) (local.get $pairs))
      (i32.or
        (call $isWindowStrip (f64.sub (local.get $sNorm) (local.get $marginNorm)) (local.get $pairs))
        (call $isWindowStrip (f64.add (local.get $sNorm) (local.get $marginNorm)) (local.get $pairs))
      )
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

  ;; Evaluates walked syntheticHeightAt(ring, ts0, localS, uM) = max(0, syntheticHeightRaw).
  (func $sampleSyntheticAt (param $worldS f64) (param $uM f64) (param $circ f64) (param $halfW f64) (param $rimPeak f64) (result f64)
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

    (local.set $wrappedS
      (if (result f64) (f64.gt (local.get $circ) (f64.convert_i32_s (i32.const 0)))
        (then (call $floorMod (local.get $worldS) (local.get $circ)))
        (else (local.get $worldS))
      )
    )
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
    (f64.max (f64.convert_i32_s (i32.const 0)) (local.get $h))
  )

  (func $cellHash (param $ix i32) (param $iz i32) (param $salt i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.add
        (i32.add
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iz) (i32.const 668265263))
        )
        (i32.mul (local.get $salt) (i32.const -2048144777))
      )
    )
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 1274126177)))
    (f64.mul (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))) (f64.promote_f32 (f32.const 2.3283064365386963e-10)))
  )

  ;; Scans 7x7 alpine volume grid using embedded `syntheticHeightAt`, populates crystalsF64,
  ;; stores cachedGroundH (f64[7]), probes (i32[5]), and crystalCount (i32[6]), returning crystalCount.
  (func (export "scanSyntheticVolume") (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $circ f64)
    (local $maxU f64)
    (local $halfW f64)
    (local $rimPeak f64)
    (local $snowlineM f64)
    (local $groundH f64)
    (local $cellS i32)
    (local $cellU i32)
    (local $totalCellsS i32)
    (local $bands i32)
    (local $seedLo i32)
    (local $probes i32)
    (local $count i32)
    (local $du i32)
    (local $ds i32)
    (local $cu i32)
    (local $cs i32)
    (local $k i32)
    (local $salt i32)
    (local $cOff i32)
    (local $cellCenterU f64)
    (local $cellCenterS f64)
    (local $cellH f64)
    (local $coldGain f64)
    (local $rS f64)
    (local $rU f64)
    (local $rH f64)
    (local $rP f64)
    (local $rF f64)

    (local.set $camS (f64.load offset=608 (i32.const 0)))
    (local.set $camU (f64.load offset=616 (i32.const 0)))
    (local.set $circ (f64.load offset=624 (i32.const 0)))
    (local.set $maxU (f64.load offset=632 (i32.const 0)))
    (local.set $halfW (f64.load offset=640 (i32.const 0)))
    (local.set $rimPeak (f64.load offset=648 (i32.const 0)))
    (local.set $snowlineM (f64.load offset=656 (i32.const 0)))

    (local.set $cellS (i32.load offset=704 (i32.const 0)))
    (local.set $cellU (i32.load offset=708 (i32.const 0)))
    (local.set $totalCellsS (i32.load offset=712 (i32.const 0)))
    (local.set $bands (i32.load offset=716 (i32.const 0)))
    (local.set $seedLo (i32.load offset=720 (i32.const 0)))

    (local.set $groundH
      (call $sampleSyntheticAt
        (local.get $camS)
        (call $clamp (local.get $camU) (f64.neg (local.get $maxU)) (local.get $maxU))
        (local.get $circ)
        (local.get $halfW)
        (local.get $rimPeak)
      )
    )
    (f64.store offset=664 (i32.const 0)
      (select (local.get $groundH) (f64.convert_i32_s (i32.const 0)) (call $isFinite (local.get $groundH)))
    )
    (local.set $probes (i32.const 1))
    (local.set $count (i32.const 0))

    (if (i32.eqz (call $isWindowExcl (local.get $camS) (local.get $circ) (local.get $bands)))
      (then
        (local.set $du (i32.const -3))
        (loop $L_U
          (block $contU
            (local.set $cu (i32.add (local.get $cellU) (local.get $du)))
            (local.set $cellCenterU
              (f64.mul (f64.add (f64.convert_i32_s (local.get $cu)) (f64.promote_f32 (f32.const 0.5))) (f64.convert_i32_s (i32.const 16)))
            )
            (br_if $contU (f64.gt (f64.abs (local.get $cellCenterU)) (local.get $maxU)))

            (local.set $ds (i32.const -3))
            (loop $L_S
              (block $contS
                (local.set $cs (i32.add (local.get $cellS) (local.get $ds)))
                (if (i32.gt_s (local.get $totalCellsS) (i32.const 0))
                  (then
                    (local.set $cs (i32.rem_s (local.get $cs) (local.get $totalCellsS)))
                    (if (i32.lt_s (local.get $cs) (i32.const 0))
                      (then (local.set $cs (i32.add (local.get $cs) (local.get $totalCellsS))))
                    )
                  )
                )
                (local.set $cellCenterS
                  (f64.mul (f64.add (f64.convert_i32_s (local.get $cs)) (f64.promote_f32 (f32.const 0.5))) (f64.convert_i32_s (i32.const 16)))
                )
                (if (f64.gt (local.get $circ) (f64.convert_i32_s (i32.const 0)))
                  (then (local.set $cellCenterS (call $floorMod (local.get $cellCenterS) (local.get $circ))))
                )
                (br_if $contS (call $isWindowExcl (local.get $cellCenterS) (local.get $circ) (local.get $bands)))

                (local.set $cellH
                  (call $sampleSyntheticAt (local.get $cellCenterS) (local.get $cellCenterU) (local.get $circ) (local.get $halfW) (local.get $rimPeak))
                )
                (local.set $probes (i32.add (local.get $probes) (i32.const 1)))
                (br_if $contS (i32.or (i32.eqz (call $isFinite (local.get $cellH))) (f64.lt (local.get $cellH) (local.get $snowlineM))))

                (local.set $coldGain
                  (f64.add
                    (f64.const 0.55)
                    (f64.mul (f64.const 0.45) (call $smoothstep (local.get $snowlineM) (f64.add (local.get $snowlineM) (f64.convert_i32_s (i32.const 140))) (local.get $cellH)))
                  )
                )

                (local.set $k (i32.const 0))
                (block $doneK
                  (loop $L_K
                    (br_if $doneK (i32.ge_s (local.get $count) (i32.const 192)))
                    (local.set $salt (i32.xor (local.get $seedLo) (i32.mul (i32.add (local.get $k) (i32.const 1)) (i32.const -1640531535))))
                    (local.set $rS (f64.sub (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $salt) (i32.const 0x11111111))) (f64.promote_f32 (f32.const 0.5))))
                    (local.set $rU (f64.sub (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $salt) (i32.const 0x22222222))) (f64.promote_f32 (f32.const 0.5))))
                    (local.set $rH (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $salt) (i32.const 0x33333333))))
                    (local.set $rP (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $salt) (i32.const 0x44444444))))
                    (local.set $rF (call $cellHash (local.get $cs) (local.get $cu) (i32.xor (local.get $salt) (i32.const 0x55555555))))

                    (local.set $cOff (i32.add (i32.const 1024) (i32.shl (local.get $count) (i32.const 6))))
                    (f64.store offset=0 (local.get $cOff)
                      (if (result f64) (f64.gt (local.get $circ) (f64.convert_i32_s (i32.const 0)))
                        (then (call $floorMod (f64.add (local.get $cellCenterS) (f64.mul (local.get $rS) (f64.convert_i32_s (i32.const 16)))) (local.get $circ)))
                        (else (f64.add (local.get $cellCenterS) (f64.mul (local.get $rS) (f64.convert_i32_s (i32.const 16)))))
                      )
                    )
                    (f64.store offset=8 (local.get $cOff)
                      (call $clamp
                        (f64.add (local.get $cellCenterU) (f64.mul (local.get $rU) (f64.convert_i32_s (i32.const 16))))
                        (f64.neg (local.get $maxU))
                        (local.get $maxU)
                      )
                    )
                    (f64.store offset=16 (local.get $cOff) (f64.add (local.get $cellH) (f64.add (f64.const 0.8) (f64.mul (local.get $rH) (f64.const 27.2)))))
                    (f64.store offset=24 (local.get $cOff) (f64.add (f64.const 0.22) (f64.mul (f64.const 0.22) (local.get $rF))))
                    (f64.store offset=32 (local.get $cOff) (f64.mul (local.get $rP) (f64.const 6.2831853)))
                    (f64.store offset=40 (local.get $cOff) (f64.add (f64.const 1.4) (f64.mul (f64.const 2.2) (local.get $rF))))
                    (f64.store offset=48 (local.get $cOff) (f64.sub (f64.add (local.get $rP) (local.get $rP)) (f64.convert_i32_s (i32.const 1))))
                    (f64.store offset=56 (local.get $cOff) (local.get $coldGain))

                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                    (local.set $k (i32.add (local.get $k) (i32.const 1)))
                    (br_if $L_K (i32.lt_s (local.get $k) (i32.const 4)))
                  )
                )
              )
              (local.set $ds (i32.add (local.get $ds) (i32.const 1)))
              (br_if $L_S (i32.le_s (local.get $ds) (i32.const 3)))
            )
          )
          (local.set $du (i32.add (local.get $du) (i32.const 1)))
          (br_if $L_U (i32.le_s (local.get $du) (i32.const 3)))
        )
      )
    )

    (i32.store offset=724 (i32.const 0) (local.get $probes))
    (i32.store offset=728 (i32.const 0) (local.get $count))
    (local.get $count)
  )

  ;; Packs cached crystals -> f32 crystal instances at offset 14336 (32 B stride), returning visible count.
  (func (export "packInstances") (param $crystalCount i32) (result i32)
    (local $camS f64)
    (local $camU f64)
    (local $circ f64)
    (local $i i32)
    (local $visible i32)
    (local $cOff i32)
    (local $oOff i32)
    (local $ds f64)
    (local $du f64)
    (local $dist f64)
    (local $distFade f64)

    (if (i32.le_s (local.get $crystalCount) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $crystalCount) (i32.const 192)) (then (local.set $crystalCount (i32.const 192))))

    (local.set $camS (f64.load offset=608 (i32.const 0)))
    (local.set $camU (f64.load offset=616 (i32.const 0)))
    (local.set $circ (f64.load offset=624 (i32.const 0)))

    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))
    (loop $L
      (block $skip
        (local.set $cOff (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 6))))
        (local.set $ds (call $wrapDeltaS (local.get $camS) (f64.load offset=0 (local.get $cOff)) (local.get $circ)))
        (local.set $du (f64.sub (f64.load offset=8 (local.get $cOff)) (local.get $camU)))
        (local.set $dist (f64.sqrt (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))))
        (br_if $skip (f64.gt (local.get $dist) (f64.convert_i32_s (i32.const 48))))

        (local.set $distFade
          (f64.mul
            (call $smoothstep (f64.const 1.2) (f64.const 4.5) (local.get $dist))
            (f64.sub (f64.convert_i32_s (i32.const 1)) (call $smoothstep (f64.const 31.2) (f64.convert_i32_s (i32.const 48)) (local.get $dist)))
          )
        )
        (br_if $skip (f64.le (local.get $distFade) (f64.const 0.01)))

        (local.set $oOff (i32.add (i32.const 14336) (i32.shl (local.get $visible) (i32.const 5))))
        (f32.store offset=0  (local.get $oOff) (f32.demote_f64 (local.get $ds)))
        (f32.store offset=4  (local.get $oOff) (f32.demote_f64 (local.get $du)))
        (f32.store offset=8  (local.get $oOff) (f32.demote_f64 (f64.load offset=16 (local.get $cOff))))
        (f32.store offset=12 (local.get $oOff) (f32.demote_f64 (f64.load offset=24 (local.get $cOff))))
        (f32.store offset=16 (local.get $oOff) (f32.demote_f64 (f64.load offset=32 (local.get $cOff))))
        (f32.store offset=20 (local.get $oOff) (f32.demote_f64 (f64.load offset=40 (local.get $cOff))))
        (f32.store offset=24 (local.get $oOff) (f32.demote_f64 (f64.load offset=48 (local.get $cOff))))
        (f32.store offset=28 (local.get $oOff) (f32.demote_f64 (f64.mul (f64.load offset=56 (local.get $cOff)) (local.get $distFade))))
        (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $L (i32.lt_s (local.get $i) (local.get $crystalCount)))
    )

    (i32.store offset=732 (i32.const 0) (local.get $visible))
    (local.get $visible)
  )
)

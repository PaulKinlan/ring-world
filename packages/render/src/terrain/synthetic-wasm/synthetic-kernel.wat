;; Hand-written zero-import WAT kernel for @arcward/render terrain/synthetic height & tile baking (#736).
;; Memory layout (1 single 64 KiB page = 65,536 B, zero growth):
;;   0..15      f64[2]   meta output [minH, maxH]
;;   64..583    f64[65]  static WAVES table (13 waves * 5 f64: ns, nu, waveM, amp, phaseTurns)
;;   608..711   f64[13]  scratch effAmp[0..12] prepared per tile/step
;;   1024..18979  f32[4489] output heights (67 x 67 row-major)
;;   19008..23232 u8[4225]  output material ids (65 x 65 row-major)
(module
  (memory (export "mem") 1 1)

  ;; 13 multi-scale rotated wave definitions matching WAVES in synthetic.ts
  (data (i32.const 64) "\00\00\00\00\00\00\f0\3f\d7\a3\70\3d\0a\d7\e3\3f\3b\fc\35\21\67\32\0b\41\00\00\00\00\00\00\64\40\ea\4b\e7\cc\43\85\ac\3f") ;; wave 0: ns=1
  (data (i32.const 104) "\00\00\00\00\00\00\00\40\33\33\33\33\33\33\f7\bf\64\20\1c\29\54\e8\f9\40\00\00\00\00\00\40\60\40\5d\29\91\45\b5\68\c6\3f") ;; wave 1: ns=2
  (data (i32.const 144) "\00\00\00\00\00\00\10\40\33\33\33\33\33\33\07\40\64\20\1c\29\54\e8\e9\40\00\00\00\00\00\c0\62\40\93\01\83\7b\16\eb\d6\3f") ;; wave 2: ns=4
  (data (i32.const 184) "\00\00\00\00\00\00\22\40\9a\99\99\99\99\99\19\c0\f0\cf\a2\d5\52\2e\d7\40\00\00\00\00\00\c0\5c\40\c4\ac\ae\a4\c8\8e\be\3f") ;; wave 3: ns=9
  (data (i32.const 224) "\00\00\00\00\00\00\33\40\66\66\66\66\66\66\2c\40\ee\06\32\0c\cb\95\c5\40\00\00\00\00\00\c0\52\40\16\18\e6\01\6e\5a\d3\3f") ;; wave 4: ns=19
  (data (i32.const 264) "\00\00\00\00\00\80\44\40\00\00\00\00\00\80\3b\c0\00\86\1a\7b\f1\bd\b4\40\00\00\00\00\00\00\4d\40\ea\4b\e7\cc\43\85\dc\3f") ;; wave 5: ns=41
  (data (i32.const 304) "\00\00\00\00\00\40\56\40\66\66\66\66\66\a6\4e\40\4d\bb\6a\e5\76\f3\a2\40\00\00\00\00\00\00\42\40\83\c8\c9\6d\30\5f\b4\3f") ;; wave 6: ns=89
  (data (i32.const 344) "\00\00\00\00\00\20\68\40\66\66\66\66\66\76\60\c0\49\84\a1\fb\bd\87\91\40\00\00\00\00\00\00\34\40\cf\06\3b\be\26\4c\d0\3f") ;; wave 7: ns=193
  (data (i32.const 384) "\00\00\00\00\00\90\79\40\9a\99\99\99\99\b1\71\40\1b\fd\99\2b\0f\78\80\40\00\00\00\00\00\00\24\40\a4\3a\3c\89\fc\76\d9\3f") ;; wave 8: ns=409
  (data (i32.const 424) "\00\00\00\00\00\88\8b\40\66\66\66\66\66\fa\82\c0\ef\0c\b9\f3\90\9f\6e\40\66\66\66\66\66\66\12\40\a9\67\02\96\ab\55\c2\3f") ;; wave 9: ns=881
  (data (i32.const 464) "\00\00\00\00\00\54\9d\40\9a\99\99\99\99\57\94\40\33\7d\85\43\8b\b0\5c\40\66\66\66\66\66\66\fe\3f\a9\67\02\96\ab\55\d2\3f") ;; wave 10: ns=1877
  (data (i32.const 504) "\00\00\00\00\00\2a\af\40\cd\cc\cc\cc\cc\9e\a5\c0\0c\6c\9c\93\5f\ff\4a\40\00\00\00\00\00\00\e8\3f\cf\06\3b\be\26\4c\b0\3f") ;; wave 11: ns=3989
  (data (i32.const 544) "\00\00\00\00\00\ff\bf\40\33\33\33\33\33\33\b6\40\c9\1a\7d\18\68\4b\3a\40\00\00\00\00\00\00\d0\3f\f0\78\ad\d9\f2\63\d5\3f") ;; wave 12: ns=8191

  ;; High-precision branchless sin(2*pi*t) via turn folding + degree-15 polynomial on [-pi/2, pi/2] (max err < 1e-11).
  (func $sinTurns (param $t f64) (result f64)
    (local $r f64) (local $ar f64) (local $x f64) (local $x2 f64)
    (local.set $r (f64.sub (local.get $t) (f64.nearest (local.get $t))))
    (local.set $ar (f64.abs (local.get $r)))
    (local.set $r
      (select
        (f64.copysign (f64.sub (f64.const 0.5) (local.get $ar)) (local.get $r))
        (local.get $r)
        (f64.gt (local.get $ar) (f64.const 0.25))
      )
    )
    (local.set $x (f64.mul (local.get $r) (f64.const 6.283185307179586)))
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (f64.mul
      (local.get $x)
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

  ;; Hermite smoothstep matching synthetic.ts smoothstep(edge0, edge1, x).
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (f64.div
        (f64.sub (local.get $x) (local.get $e0))
        (f64.sub (local.get $e1) (local.get $e0))
      )
    )
    (local.set $t (f64.max (f64.const 0.0) (f64.min (f64.const 1.0) (local.get $t))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))
    )
  )

  ;; Precomputes per-wave effective amplitude effAmp[0..12] into scratch at 608 + i * 8,
  ;; returning active wave count [0..13] since WAVES waveM is strictly decreasing.
  (func $prepWaves (param $stepM f64) (result i32)
    (local $i i32)
    (local $active i32)
    (local $hasRollOff i32)
    (local $fadeLo f64)
    (local $fadeHi f64)
    (local $off i32)
    (local $waveM f64)
    (local $amp f64)
    (local $weight f64)

    (local.set $hasRollOff (f64.gt (local.get $stepM) (f64.const 0.0)))
    (local.set $fadeLo (f64.mul (local.get $stepM) (f64.const 3.0)))
    (local.set $fadeHi (f64.mul (local.get $stepM) (f64.const 8.0)))

    (block $break
      (loop $L
        (br_if $break (i32.ge_s (local.get $i) (i32.const 13)))
        (local.set $off (i32.add (i32.const 64) (i32.mul (local.get $i) (i32.const 40))))
        (local.set $waveM (f64.load (i32.add (local.get $off) (i32.const 16))))
        (local.set $amp (f64.load (i32.add (local.get $off) (i32.const 24))))
        (local.set $weight (f64.const 1.0))
        (if (local.get $hasRollOff)
          (then
            (if (f64.le (local.get $waveM) (local.get $fadeLo))
              (then (br $break))
            )
            (if (f64.lt (local.get $waveM) (local.get $fadeHi))
              (then (local.set $weight (call $smoothstep (local.get $fadeLo) (local.get $fadeHi) (local.get $waveM))))
            )
          )
        )
        (f64.store
          (i32.add (i32.const 608) (i32.shl (local.get $i) (i32.const 3)))
          (f64.mul (local.get $amp) (local.get $weight))
        )
        (local.set $active (i32.add (local.get $i) (i32.const 1)))
        (local.set $i (local.get $active))
        (br $L)
      )
    )
    (local.get $active)
  )

  ;; Precomputes rim-spill elevation offset at uM for row-constant evaluation.
  (func $evalRimTerm (param $uM f64) (param $halfW f64) (param $rimPeak f64) (result f64)
    (local $rimFrac f64)
    (local $rim f64)
    (if (result f64) (f64.gt (local.get $halfW) (f64.const 0.0))
      (then
        (local.set $rimFrac (f64.div (f64.abs (local.get $uM)) (local.get $halfW)))
        (if (result f64) (f64.gt (local.get $rimFrac) (f64.const 0.72))
          (then
            (local.set $rim (call $smoothstep (f64.const 0.72) (f64.const 1.0) (local.get $rimFrac)))
            (f64.mul (f64.mul (local.get $rim) (local.get $rim)) (local.get $rimPeak))
          )
          (else (f64.const 0.0))
        )
      )
      (else (f64.const 0.0))
    )
  )

  ;; Evaluates raw analytic height given precomputed uNorm, rimTerm, and active wave count.
  (func $evalHeightCore
    (param $ts0 f64)
    (param $sOffM f64)
    (param $uNorm f64)
    (param $rimTerm f64)
    (param $activeN i32)
    (result f64)
    (local $carry f64)
    (local $localS f64)
    (local $wrapped f64)
    (local $sNorm f64)
    (local $sw f64)
    (local $uw f64)
    (local $h f64)
    (local $i i32)
    (local $off i32)
    (local $s f64)
    (local $effAmp f64)

    ;; carry = floor(sOffsetM / 64), localS = sOffsetM - carry * 64
    (local.set $carry (f64.floor (f64.mul (local.get $sOffM) (f64.const 0.015625))))
    (local.set $localS (f64.sub (local.get $sOffM) (f64.mul (local.get $carry) (f64.const 64.0))))

    ;; wrapped = floorMod(ts0 + carry, 4096) in float64 to support great-ring ts0 ~ 1.5e10 cleanly
    (local.set $wrapped (f64.add (local.get $ts0) (local.get $carry)))
    (local.set $wrapped
      (f64.sub
        (local.get $wrapped)
        (f64.mul (f64.floor (f64.mul (local.get $wrapped) (f64.const 0.000244140625))) (f64.const 4096.0))
      )
    )
    (if (f64.ge (local.get $wrapped) (f64.const 4096.0))
      (then (local.set $wrapped (f64.const 0.0)))
    )

    (local.set $sNorm
      (f64.mul
        (f64.add (f64.mul (local.get $wrapped) (f64.const 64.0)) (local.get $localS))
        (f64.const 0.000003814697265625)
      )
    )

    ;; Domain warp
    (local.set $sw
      (f64.add
        (local.get $sNorm)
        (f64.mul
          (f64.const 0.008)
          (call $sinTurns
            (f64.add
              (f64.add
                (f64.mul (f64.const 2.0) (local.get $sNorm))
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
                (f64.mul (f64.const 2.0) (local.get $sNorm))
              )
              (f64.const 0.47281692032865347)
            )
          )
        )
      )
    )

    (local.set $h (f64.const 55.0))
    (block $done
      (loop $W
        (br_if $done (i32.ge_s (local.get $i) (local.get $activeN)))
        (local.set $off (i32.add (i32.const 64) (i32.mul (local.get $i) (i32.const 40))))
        (local.set $effAmp (f64.load (i32.add (i32.const 608) (i32.shl (local.get $i) (i32.const 3)))))
        (local.set $s
          (call $sinTurns
            (f64.add
              (f64.add
                (f64.mul (f64.load (local.get $off)) (local.get $sw))
                (f64.mul (f64.load (i32.add (local.get $off) (i32.const 8))) (local.get $uw))
              )
              (f64.load (i32.add (local.get $off) (i32.const 32)))
            )
          )
        )
        ;; Ridged mask 0x02ec = bits 2,3,5,6,7,9
        (if (i32.and (i32.shr_u (i32.const 748) (local.get $i)) (i32.const 1))
          (then
            (local.set $h
              (f64.add
                (local.get $h)
                (f64.mul
                  (local.get $effAmp)
                  (f64.sub
                    (f64.mul
                      (f64.sub
                        (f64.const 1.0)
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
            (local.set $h (f64.add (local.get $h) (f64.mul (local.get $effAmp) (local.get $s))))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $W)
      )
    )
    (f64.add (local.get $h) (local.get $rimTerm))
  )

  ;; Single-point analytic evaluator exported for syntheticHeightRaw / syntheticHeightAt.
  (func (export "evalHeightRaw")
    (param $ts0 f64)
    (param $sOffM f64)
    (param $uM f64)
    (param $sampleStepM f64)
    (param $halfW f64)
    (param $rimPeak f64)
    (result f64)
    (local $activeN i32)
    (local.set $activeN (call $prepWaves (local.get $sampleStepM)))
    (call $evalHeightCore
      (local.get $ts0)
      (local.get $sOffM)
      (f64.mul (local.get $uM) (f64.const 0.000003814697265625))
      (call $evalRimTerm (local.get $uM) (local.get $halfW) (local.get $rimPeak))
      (local.get $activeN)
    )
  )

  ;; Generates full 67x67 heights (at byte 1024), 65x65 material ids (at byte 19008), and [minH, maxH] (at byte 0).
  (func (export "generateTile")
    (param $tileTs0 f64)
    (param $baseU f64)
    (param $stepM f64)
    (param $halfW f64)
    (param $rimPeak f64)
    (local $activeN i32)
    (local $gy i32)
    (local $gx i32)
    (local $inY i32)
    (local $uM f64)
    (local $uNorm f64)
    (local $rimTerm f64)
    (local $h f64)
    (local $minH f64)
    (local $maxH f64)
    (local $rowPtr i32)
    (local $j i32)
    (local $i i32)
    (local $cPtr i32)
    (local $matPtr i32)
    (local $inv2Step f64)
    (local $dhds f64)
    (local $dhdu f64)
    (local $slope f64)
    (local $mat i32)

    (local.set $activeN (call $prepWaves (local.get $stepM)))
    (local.set $minH (f64.const inf))
    (local.set $maxH (f64.const -inf))

    ;; 67 x 67 height samples
    (loop $GY
      (local.set $uM
        (f64.add
          (local.get $baseU)
          (f64.mul (f64.convert_i32_s (i32.sub (local.get $gy) (i32.const 1))) (local.get $stepM))
        )
      )
      (local.set $uNorm (f64.mul (local.get $uM) (f64.const 0.000003814697265625)))
      (local.set $rimTerm (call $evalRimTerm (local.get $uM) (local.get $halfW) (local.get $rimPeak)))
      (local.set $inY (i32.and (i32.ge_s (local.get $gy) (i32.const 1)) (i32.le_s (local.get $gy) (i32.const 65))))
      (local.set $rowPtr (i32.add (i32.const 1024) (i32.mul (local.get $gy) (i32.const 268))))
      (local.set $gx (i32.const 0))

      (loop $GX
        (local.set $h
          (f64.max
            (f64.const 0.0)
            (call $evalHeightCore
              (local.get $tileTs0)
              (f64.mul (f64.convert_i32_s (i32.sub (local.get $gx) (i32.const 1))) (local.get $stepM))
              (local.get $uNorm)
              (local.get $rimTerm)
              (local.get $activeN)
            )
          )
        )
        (f32.store (i32.add (local.get $rowPtr) (i32.shl (local.get $gx) (i32.const 2))) (f32.demote_f64 (local.get $h)))
        (if (i32.and (local.get $inY) (i32.and (i32.ge_s (local.get $gx) (i32.const 1)) (i32.le_s (local.get $gx) (i32.const 65))))
          (then
            (local.set $minH (f64.min (local.get $minH) (local.get $h)))
            (local.set $maxH (f64.max (local.get $maxH) (local.get $h)))
          )
        )
        (local.set $gx (i32.add (local.get $gx) (i32.const 1)))
        (br_if $GX (i32.lt_s (local.get $gx) (i32.const 67)))
      )
      (local.set $gy (i32.add (local.get $gy) (i32.const 1)))
      (br_if $GY (i32.lt_s (local.get $gy) (i32.const 67)))
    )

    (f64.store (i32.const 0) (local.get $minH))
    (f64.store (i32.const 8) (local.get $maxH))

    ;; 65 x 65 material ids from finite-difference height & slope (1-texel border guarantees in-bounds)
    (local.set $inv2Step (f64.div (f64.const 1.0) (f64.mul (f64.const 2.0) (local.get $stepM))))
    (local.set $j (i32.const 0))
    (loop $MJ
      ;; center row hy = j + 1; starting at hx = 1 -> byte offset 1024 + (j+1)*268 + 4
      (local.set $cPtr (i32.add (i32.const 1028) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 268))))
      (local.set $matPtr (i32.add (i32.const 19008) (i32.mul (local.get $j) (i32.const 65))))
      (local.set $i (i32.const 0))

      (loop $MI
        (local.set $h (f64.promote_f32 (f32.load (local.get $cPtr))))
        (local.set $dhds
          (f64.mul
            (f64.sub
              (f64.promote_f32 (f32.load (i32.add (local.get $cPtr) (i32.const 4))))
              (f64.promote_f32 (f32.load (i32.sub (local.get $cPtr) (i32.const 4))))
            )
            (local.get $inv2Step)
          )
        )
        (local.set $dhdu
          (f64.mul
            (f64.sub
              (f64.promote_f32 (f32.load (i32.add (local.get $cPtr) (i32.const 268))))
              (f64.promote_f32 (f32.load (i32.sub (local.get $cPtr) (i32.const 268))))
            )
            (local.get $inv2Step)
          )
        )
        (local.set $slope
          (f64.sqrt
            (f64.add (f64.mul (local.get $dhds) (local.get $dhds)) (f64.mul (local.get $dhdu) (local.get $dhdu)))
          )
        )
        ;; syntheticMaterial(h, slope): 0=water, 1=sand, 4=snow, 3=rock, 2=grass
        (if (f64.le (local.get $h) (f64.const 0.25))
          (then (local.set $mat (i32.const 0)))
          (else
            (if (i32.and (f64.le (local.get $h) (f64.const 12.0)) (f64.lt (local.get $slope) (f64.const 0.28)))
              (then (local.set $mat (i32.const 1)))
              (else
                (if (i32.and (f64.gt (local.get $h) (f64.const 360.0)) (f64.lt (local.get $slope) (f64.const 0.6)))
                  (then (local.set $mat (i32.const 4)))
                  (else
                    (if (i32.or (f64.gt (local.get $slope) (f64.const 0.36)) (f64.gt (local.get $h) (f64.const 280.0)))
                      (then (local.set $mat (i32.const 3)))
                      (else (local.set $mat (i32.const 2)))
                    )
                  )
                )
              )
            )
          )
        )
        (i32.store8 (i32.add (local.get $matPtr) (local.get $i)) (local.get $mat))
        (local.set $cPtr (i32.add (local.get $cPtr) (i32.const 4)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $MI (i32.lt_s (local.get $i) (i32.const 65)))
      )
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $MJ (i32.lt_s (local.get $j) (i32.const 65)))
    )
  )
)

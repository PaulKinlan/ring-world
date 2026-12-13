;; Hand-written WebAssembly Text (WAT) arch overview generator, band downsample / f16 converter,
;; and RGBA8 mipmap pyramid builder for packages/render/src/sky/overview.ts (issue #1900).
;;
;; Strictly <= 4,096 bytes compiled so `new WebAssembly.Module(bytes)` runs synchronously with
;; zero imports on main threads, Web Workers, and Node (with TS fallback when WASM is blocked).

(module
  (memory (export "mem") 1 512)

  (func $clamp01 (param $x f64) (result f64)
    (if (f64.gt (local.get $x) (f64.const 0.0))
      (then
        (if (f64.lt (local.get $x) (f64.const 1.0))
          (then (return (local.get $x))))
        (return (f64.const 1.0))))
    (f64.const 0.0))

  (func $lerp (param $a f64) (param $b f64) (param $t f64) (result f64)
    (f64.add (local.get $a) (f64.mul (f64.sub (local.get $b) (local.get $a)) (local.get $t))))

  ;; Assumes e0 < e1 (true for every curve in overview.ts).
  (func $smoothstep (param $e0 f64) (param $e1 f64) (param $x f64) (result f64)
    (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div (f64.sub (local.get $x) (local.get $e0)) (f64.sub (local.get $e1) (local.get $e0)))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t)))))

  ;; Exact JS Math.round(clamp(v, 0, 255)) for finite v.
  (func $roundByte (param $v f64) (result i32)
    (local $f f64)
    (if (f64.le (local.get $v) (f64.const 0.0))
      (then (return (i32.const 0))))
    (if (f64.ge (local.get $v) (f64.const 255.0))
      (then (return (i32.const 255))))
    (local.set $f (f64.floor (local.get $v)))
    (i32.trunc_f64_u
      (select
        (f64.add (local.get $f) (f64.const 1.0))
        (local.get $f)
        (f64.ge (f64.sub (local.get $v) (local.get $f)) (f64.const 0.5)))))

  (func $hash2i (param $ix i32) (param $iy i32) (param $seed i32) (result f64)
    (local $h i32)
    (local.set $h
      (i32.xor
        (i32.xor
          (i32.mul (local.get $ix) (i32.const 374761393))
          (i32.mul (local.get $iy) (i32.const 668265263)))
        (i32.mul (local.get $seed) (i32.const 1442695041))))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13)))
        (i32.const 1274126177)))
    (f64.mul
      (f64.convert_i32_u (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))
      (f64.const 2.3283064365386963e-10)))

  ;; Evaluates a full periodic FBM row octave-by-octave with row-hoisted y/vs and
  ;; register-cached x lattice corners (a, b-a, c-a, a-b-c+d) across adjacent same-cell cols.
  ;; Returns wSum (exact divisor matching periodicFbm's `sum / wSum`).
  (func $accumFbmRow
    (param $dstPtr i32)
    (param $width i32)
    (param $u01 f64)
    (param $period i32)
    (param $aspectU f64)
    (param $octaves i32)
    (param $seed i32)
    (result f64)
    (local $wf f64)
    (local $o i32)
    (local $col i32)
    (local $pOff i32)
    (local $pf f64)
    (local $amp f64)
    (local $wSum f64)
    (local $octSeed i32)
    (local $uy f64)
    (local $iy0f f64)
    (local $fy f64)
    (local $vs f64)
    (local $iy0 i32)
    (local $iy1 i32)
    (local $sx f64)
    (local $ix0f f64)
    (local $fx f64)
    (local $ux f64)
    (local $ix0 i32)
    (local $lastIx0 i32)
    (local $x0 i32)
    (local $x1 i32)
    (local $a f64)
    (local $b f64)
    (local $c f64)
    (local $d f64)
    (local $ca f64)
    (local $ba f64)
    (local $ca_base f64)
    (local $abcd f64)
    (local $n f64)
    (local $invWf f64)
    (local $isPow2W i32)

    (local.set $wf (f64.convert_i32_s (local.get $width)))
    (local.set $invWf (f64.div (f64.const 1.0) (local.get $wf)))
    (local.set $isPow2W
      (i32.eqz (i32.and (local.get $width) (i32.sub (local.get $width) (i32.const 1)))))
    (local.set $amp (f64.const 1.0))
    (local.set $octSeed (local.get $seed))

    (loop $octLoop
      (if (i32.lt_s (local.get $o) (local.get $octaves))
        (then
          (local.set $pf (f64.convert_i32_s (local.get $period)))
          (local.set $uy
            (f64.add
              (f64.mul (f64.mul (local.get $u01) (local.get $pf)) (local.get $aspectU))
              (f64.mul (f64.convert_i32_s (local.get $o)) (f64.const 13.7))))
          (local.set $iy0f (f64.floor (local.get $uy)))
          (local.set $fy (f64.sub (local.get $uy) (local.get $iy0f)))
          (local.set $vs
            (f64.mul
              (f64.mul (local.get $fy) (local.get $fy))
              (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fy)))))
          (local.set $iy0 (i32.trunc_f64_s (local.get $iy0f)))
          (local.set $iy1 (i32.add (local.get $iy0) (i32.const 1)))

          (local.set $lastIx0 (i32.const -1))
          (local.set $col (i32.const 0))
          (local.set $pOff (local.get $dstPtr))
          (loop $colLoop
            (if (i32.lt_s (local.get $col) (local.get $width))
              (then
                (if (local.get $isPow2W)
                  (then
                    (local.set $sx
                      (f64.mul
                        (f64.mul (f64.add (f64.convert_i32_s (local.get $col)) (f64.const 0.5)) (local.get $invWf))
                        (local.get $pf))))
                  (else
                    (local.set $sx
                      (f64.mul
                        (f64.div (f64.add (f64.convert_i32_s (local.get $col)) (f64.const 0.5)) (local.get $wf))
                        (local.get $pf)))))
                (local.set $ix0f (f64.floor (local.get $sx)))
                (local.set $fx (f64.sub (local.get $sx) (local.get $ix0f)))
                (local.set $ux
                  (f64.mul
                    (f64.mul (local.get $fx) (local.get $fx))
                    (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $fx)))))
                (local.set $ix0 (i32.trunc_f64_s (local.get $ix0f)))

                (if (i32.ne (local.get $ix0) (local.get $lastIx0))
                  (then
                    (local.set $lastIx0 (local.get $ix0))
                    (local.set $x0 (i32.rem_u (local.get $ix0) (local.get $period)))
                    (local.set $x1
                      (i32.rem_u (i32.add (local.get $ix0) (i32.const 1)) (local.get $period)))
                    (local.set $a (call $hash2i (local.get $x0) (local.get $iy0) (local.get $octSeed)))
                    (local.set $b (call $hash2i (local.get $x1) (local.get $iy0) (local.get $octSeed)))
                    (local.set $c (call $hash2i (local.get $x0) (local.get $iy1) (local.get $octSeed)))
                    (local.set $d (call $hash2i (local.get $x1) (local.get $iy1) (local.get $octSeed)))
                    (local.set $ba (f64.sub (local.get $b) (local.get $a)))
                    (local.set $ca_base (f64.sub (local.get $c) (local.get $a)))
                    (local.set $abcd
                      (f64.add
                        (f64.sub (f64.sub (local.get $a) (local.get $b)) (local.get $c))
                        (local.get $d)))))

                (local.set $n
                  (f64.add
                    (f64.add (local.get $a) (f64.mul (local.get $ba) (local.get $ux)))
                    (f64.mul
                      (f64.add (local.get $ca_base) (f64.mul (local.get $abcd) (local.get $ux)))
                      (local.get $vs))))

                (if (i32.eqz (local.get $o))
                  (then
                    (f64.store (local.get $pOff) (f64.mul (local.get $amp) (local.get $n))))
                  (else
                    (f64.store
                      (local.get $pOff)
                      (f64.add (f64.load (local.get $pOff)) (f64.mul (local.get $amp) (local.get $n))))))

                (local.set $pOff (i32.add (local.get $pOff) (i32.const 8)))
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLoop))))

          (local.set $wSum (f64.add (local.get $wSum) (local.get $amp)))
          (local.set $period (i32.shl (local.get $period) (i32.const 1)))
          (local.set $amp (f64.mul (local.get $amp) (f64.const 0.52)))
          (local.set $octSeed (i32.add (local.get $octSeed) (i32.const 1013)))
          (local.set $o (i32.add (local.get $o) (i32.const 1)))
          (br $octLoop))))
    (local.get $wSum))

  ;; scratchPtr needs 3 * width * 8 bytes of aligned f64 scratch space.
  (func (export "genOverviewRows")
    (param $scratchPtr i32)
    (param $albedoPtr i32)
    (param $heightsPtr i32)
    (param $width i32)
    (param $height i32)
    (param $rowStart i32)
    (param $rowCount i32)
    (param $seedLo i32)
    (param $seedHi i32)
    (param $seedRidge i32)
    (param $aspectU f64)
    (param $seaLevel f64)
    (local $r i32)
    (local $row i32)
    (local $col i32)
    (local $hf f64)
    (local $uNorm f64)
    (local $u01 f64)
    (local $rimBoost f64)
    (local $pMacro i32)
    (local $pMoist i32)
    (local $pRidge i32)
    (local $wMacro f64)
    (local $wMoist f64)
    (local $wRidge f64)
    (local $off8 i32)
    (local $macro f64)
    (local $moisture f64)
    (local $ridgeRaw f64)
    (local $ridge f64)
    (local $hVal f64)
    (local $depth f64)
    (local $shelf f64)
    (local $elev f64)
    (local $aridMix f64)
    (local $elevCurve f64)
    (local $coast f64)
    (local $rock f64)
    (local $snow f64)
    (local $rr f64)
    (local $gg f64)
    (local $bb f64)
    (local $alpha i32)
    (local $heightM f64)
    (local $aOff i32)
    (local $hOff i32)
    (local $oceanDenom f64)
    (local $landDenom f64)
    (local $stride8 i32)

    (local.set $hf (f64.convert_i32_s (local.get $height)))
    (local.set $oceanDenom
      (select (f64.const 0.05) (local.get $seaLevel) (f64.lt (local.get $seaLevel) (f64.const 0.05))))
    (local.set $landDenom (f64.sub (f64.const 1.0) (local.get $seaLevel)))
    (if (f64.lt (local.get $landDenom) (f64.const 0.1))
      (then (local.set $landDenom (f64.const 0.1))))
    (local.set $stride8 (i32.shl (local.get $width) (i32.const 3)))
    (local.set $pMacro (local.get $scratchPtr))
    (local.set $pMoist (i32.add (local.get $pMacro) (local.get $stride8)))
    (local.set $pRidge (i32.add (local.get $pMoist) (local.get $stride8)))
    (local.set $aOff (local.get $albedoPtr))
    (local.set $hOff (local.get $heightsPtr))

    (loop $rowLoop
      (if (i32.lt_s (local.get $r) (local.get $rowCount))
        (then
          (local.set $row (i32.add (local.get $rowStart) (local.get $r)))
          (local.set $uNorm
            (f64.sub
              (f64.mul
                (f64.div (f64.add (f64.convert_i32_s (local.get $row)) (f64.const 0.5)) (local.get $hf))
                (f64.const 2.0))
              (f64.const 1.0)))
          (local.set $u01 (f64.add (f64.mul (local.get $uNorm) (f64.const 0.5)) (f64.const 0.5)))
          (local.set $rimBoost
            (f64.mul
              (call $smoothstep (f64.const 0.74) (f64.const 0.99) (f64.abs (local.get $uNorm)))
              (f64.const 0.28)))

          (local.set $wMacro
            (call $accumFbmRow
              (local.get $pMacro) (local.get $width) (local.get $u01)
              (i32.const 16) (local.get $aspectU) (i32.const 5) (local.get $seedLo)))
          (local.set $wMoist
            (call $accumFbmRow
              (local.get $pMoist) (local.get $width) (local.get $u01)
              (i32.const 12) (local.get $aspectU) (i32.const 4) (local.get $seedHi)))
          (local.set $wRidge
            (call $accumFbmRow
              (local.get $pRidge) (local.get $width) (local.get $u01)
              (i32.const 32) (local.get $aspectU) (i32.const 3) (local.get $seedRidge)))

          (local.set $col (i32.const 0))
          (local.set $off8 (i32.const 0))
          (loop $colLoop
            (if (i32.lt_s (local.get $col) (local.get $width))
              (then
                (local.set $macro
                  (f64.div (f64.load (i32.add (local.get $pMacro) (local.get $off8))) (local.get $wMacro)))
                (local.set $moisture
                  (f64.div (f64.load (i32.add (local.get $pMoist) (local.get $off8))) (local.get $wMoist)))
                (local.set $ridgeRaw
                  (f64.div (f64.load (i32.add (local.get $pRidge) (local.get $off8))) (local.get $wRidge)))
                (local.set $ridge
                  (f64.sub
                    (f64.const 1.0)
                    (f64.abs (f64.sub (f64.mul (f64.const 2.0) (local.get $ridgeRaw)) (f64.const 1.0)))))
                (local.set $hVal
                  (f64.add
                    (f64.add (f64.mul (local.get $macro) (f64.const 0.82)) (f64.mul (local.get $ridge) (f64.const 0.18)))
                    (local.get $rimBoost)))

                (if (f64.lt (local.get $hVal) (local.get $seaLevel))
                  (then
                    (local.set $depth
                      (call $clamp01 (f64.div (f64.sub (local.get $seaLevel) (local.get $hVal)) (local.get $oceanDenom))))
                    (local.set $shelf (call $smoothstep (f64.const 0.0) (f64.const 0.28) (local.get $depth)))
                    (local.set $rr (call $lerp (f64.const 0.07) (f64.const 0.014) (local.get $shelf)))
                    (local.set $gg (call $lerp (f64.const 0.34) (f64.const 0.075) (local.get $shelf)))
                    (local.set $bb (call $lerp (f64.const 0.44) (f64.const 0.22) (local.get $shelf)))
                    (local.set $alpha
                      (call $roundByte
                        (call $lerp
                          (f64.const 205.0)
                          (f64.const 255.0)
                          (call $smoothstep (f64.const 0.0) (f64.const 0.08) (local.get $depth)))))
                    (local.set $heightM (f64.mul (f64.neg (local.get $depth)) (f64.const 4200.0))))
                  (else
                    (local.set $elev
                      (call $clamp01 (f64.div (f64.sub (local.get $hVal) (local.get $seaLevel)) (local.get $landDenom))))
                    (local.set $aridMix (call $smoothstep (f64.const 0.42) (f64.const 0.66) (local.get $moisture)))
                    (local.set $elevCurve (call $smoothstep (f64.const 0.1) (f64.const 0.55) (local.get $elev)))
                    (local.set $rr
                      (call $lerp
                        (call $lerp (f64.const 0.17) (f64.const 0.08) (local.get $elevCurve))
                        (call $lerp (f64.const 0.62) (f64.const 0.44) (local.get $elevCurve))
                        (local.get $aridMix)))
                    (local.set $gg
                      (call $lerp
                        (call $lerp (f64.const 0.38) (f64.const 0.22) (local.get $elevCurve))
                        (call $lerp (f64.const 0.51) (f64.const 0.31) (local.get $elevCurve))
                        (local.get $aridMix)))
                    (local.set $bb
                      (call $lerp
                        (call $lerp (f64.const 0.14) (f64.const 0.09) (local.get $elevCurve))
                        (call $lerp (f64.const 0.32) (f64.const 0.19) (local.get $elevCurve))
                        (local.get $aridMix)))
                    (local.set $coast (call $smoothstep (f64.const 0.0) (f64.const 0.04) (local.get $elev)))
                    (local.set $rr (call $lerp (f64.const 0.68) (local.get $rr) (local.get $coast)))
                    (local.set $gg (call $lerp (f64.const 0.63) (local.get $gg) (local.get $coast)))
                    (local.set $bb (call $lerp (f64.const 0.48) (local.get $bb) (local.get $coast)))
                    (local.set $rock (call $smoothstep (f64.const 0.48) (f64.const 0.72) (local.get $elev)))
                    (local.set $rr (call $lerp (local.get $rr) (f64.const 0.36) (local.get $rock)))
                    (local.set $gg (call $lerp (local.get $gg) (f64.const 0.34) (local.get $rock)))
                    (local.set $bb (call $lerp (local.get $bb) (f64.const 0.33) (local.get $rock)))
                    (local.set $snow (call $smoothstep (f64.const 0.74) (f64.const 0.9) (local.get $elev)))
                    (local.set $rr (call $lerp (local.get $rr) (f64.const 0.88) (local.get $snow)))
                    (local.set $gg (call $lerp (local.get $gg) (f64.const 0.91) (local.get $snow)))
                    (local.set $bb (call $lerp (local.get $bb) (f64.const 0.96) (local.get $snow)))
                    (local.set $alpha (i32.const 0))
                    (local.set $heightM (f64.mul (f64.mul (local.get $elev) (local.get $elev)) (f64.const 7500.0)))))

                (i32.store8 (local.get $aOff) (call $roundByte (f64.mul (local.get $rr) (f64.const 255.0))))
                (i32.store8 offset=1 (local.get $aOff) (call $roundByte (f64.mul (local.get $gg) (f64.const 255.0))))
                (i32.store8 offset=2 (local.get $aOff) (call $roundByte (f64.mul (local.get $bb) (f64.const 255.0))))
                (i32.store8 offset=3 (local.get $aOff) (local.get $alpha))
                (f32.store (local.get $hOff) (f32.demote_f64 (local.get $heightM)))

                (local.set $aOff (i32.add (local.get $aOff) (i32.const 4)))
                (local.set $hOff (i32.add (local.get $hOff) (i32.const 4)))
                (local.set $off8 (i32.add (local.get $off8) (i32.const 8)))
                (local.set $col (i32.add (local.get $col) (i32.const 1)))
                (br $colLoop))))
          (local.set $r (i32.add (local.get $r) (i32.const 1)))
          (br $rowLoop)))))

  ;; Converts an IEEE 754 binary32 bit pattern (as i32) to finite-clamped binary16 (u16).
  (func $f32BitsToF16 (param $x i32) (result i32)
    (local $sign i32)
    (local $exp i32)
    (local $mant i32)
    (local $shift i32)
    (local $combined i32)
    (if (i32.eq (i32.and (local.get $x) (i32.const 0x7f800000)) (i32.const 0x7f800000))
      (then (return (i32.const 0))))
    (local.set $sign (i32.and (i32.shr_u (local.get $x) (i32.const 16)) (i32.const 0x8000)))
    (local.set $exp (i32.sub (i32.and (i32.shr_u (local.get $x) (i32.const 23)) (i32.const 0xff)) (i32.const 112)))
    (local.set $mant (i32.and (local.get $x) (i32.const 0x007fffff)))
    (if (i32.le_s (local.get $exp) (i32.const 0))
      (then
        (if (i32.lt_s (local.get $exp) (i32.const -10))
          (then (return (local.get $sign))))
        (local.set $shift (i32.sub (i32.const 14) (local.get $exp)))
        (return
          (i32.or
            (local.get $sign)
            (i32.shr_u
              (i32.add
                (i32.or (local.get $mant) (i32.const 0x00800000))
                (i32.shl (i32.const 1) (i32.sub (local.get $shift) (i32.const 1))))
              (local.get $shift))))))
    (if (i32.ge_s (local.get $exp) (i32.const 31))
      (then (return (i32.or (local.get $sign) (i32.const 0x7bff)))))
    (local.set $combined
      (i32.add
        (i32.shl (local.get $exp) (i32.const 10))
        (i32.shr_u (i32.add (local.get $mant) (i32.const 0x00001000)) (i32.const 13))))
    (if (i32.ge_s (local.get $combined) (i32.const 0x7c00))
      (then (return (i32.or (local.get $sign) (i32.const 0x7bff)))))
    (i32.or (local.get $sign) (local.get $combined)))

  ;; Horizontal power-of-2 downsample for factor >= 2: averages RGBA8 + finite heights -> u16 f16.
  (func (export "downsampleBand")
    (param $srcAlbedoPtr i32)
    (param $srcHeightsPtr i32)
    (param $dstAlbedoPtr i32)
    (param $dstHeightsPtr i32)
    (param $inW i32)
    (param $outW i32)
    (param $rowCount i32)
    (param $factor i32)
    (local $r i32)
    (local $c i32)
    (local $k i32)
    (local $srcIdx i32)
    (local $so i32)
    (local $dOff i32)
    (local $hOff i32)
    (local $sr i32)
    (local $sg i32)
    (local $sb i32)
    (local $sa i32)
    (local $sh f64)
    (local $hCount i32)
    (local $hBits i32)
    (local $halfFactor i32)
    (local $avgH f32)

    (local.set $halfFactor (i32.shr_u (local.get $factor) (i32.const 1)))
    (local.set $dOff (local.get $dstAlbedoPtr))
    (local.set $hOff (local.get $dstHeightsPtr))

    (loop $rLoop
      (if (i32.lt_s (local.get $r) (local.get $rowCount))
        (then
          (local.set $c (i32.const 0))
          (loop $cLoop
            (if (i32.lt_s (local.get $c) (local.get $outW))
              (then
                (local.set $sr (i32.const 0))
                (local.set $sg (i32.const 0))
                (local.set $sb (i32.const 0))
                (local.set $sa (i32.const 0))
                (local.set $sh (f64.const 0.0))
                (local.set $hCount (i32.const 0))
                (local.set $srcIdx
                  (i32.add
                    (i32.mul (local.get $r) (local.get $inW))
                    (i32.mul (local.get $c) (local.get $factor))))
                (local.set $k (i32.const 0))
                (loop $kLoop
                  (if (i32.lt_s (local.get $k) (local.get $factor))
                    (then
                      (local.set $so
                        (i32.add (local.get $srcAlbedoPtr) (i32.shl (local.get $srcIdx) (i32.const 2))))
                      (local.set $sr (i32.add (local.get $sr) (i32.load8_u (local.get $so))))
                      (local.set $sg (i32.add (local.get $sg) (i32.load8_u offset=1 (local.get $so))))
                      (local.set $sb (i32.add (local.get $sb) (i32.load8_u offset=2 (local.get $so))))
                      (local.set $sa (i32.add (local.get $sa) (i32.load8_u offset=3 (local.get $so))))
                      (local.set $hBits
                        (i32.load
                          (i32.add (local.get $srcHeightsPtr) (i32.shl (local.get $srcIdx) (i32.const 2)))))
                      (if (i32.ne (i32.and (local.get $hBits) (i32.const 0x7f800000)) (i32.const 0x7f800000))
                        (then
                          (local.set $sh
                            (f64.add (local.get $sh) (f64.promote_f32 (f32.reinterpret_i32 (local.get $hBits)))))
                          (local.set $hCount (i32.add (local.get $hCount) (i32.const 1)))))
                      (local.set $srcIdx (i32.add (local.get $srcIdx) (i32.const 1)))
                      (local.set $k (i32.add (local.get $k) (i32.const 1)))
                      (br $kLoop))))

                (i32.store8 (local.get $dOff)
                  (i32.div_u (i32.add (local.get $sr) (local.get $halfFactor)) (local.get $factor)))
                (i32.store8 offset=1 (local.get $dOff)
                  (i32.div_u (i32.add (local.get $sg) (local.get $halfFactor)) (local.get $factor)))
                (i32.store8 offset=2 (local.get $dOff)
                  (i32.div_u (i32.add (local.get $sb) (local.get $halfFactor)) (local.get $factor)))
                (i32.store8 offset=3 (local.get $dOff)
                  (i32.div_u (i32.add (local.get $sa) (local.get $halfFactor)) (local.get $factor)))

                (if (i32.gt_s (local.get $hCount) (i32.const 0))
                  (then
                    (local.set $avgH
                      (f32.demote_f64 (f64.div (local.get $sh) (f64.convert_i32_s (local.get $hCount)))))
                    (i32.store16 (local.get $hOff) (call $f32BitsToF16 (i32.reinterpret_f32 (local.get $avgH)))))
                  (else
                    (i32.store16 (local.get $hOff) (i32.const 0))))

                (local.set $dOff (i32.add (local.get $dOff) (i32.const 4)))
                (local.set $hOff (i32.add (local.get $hOff) (i32.const 2)))
                (local.set $c (i32.add (local.get $c) (i32.const 1)))
                (br $cLoop))))
          (local.set $r (i32.add (local.get $r) (i32.const 1)))
          (br $rLoop)))))

  ;; SWAR box-filtered RGBA8 mip downsample: horizontal wrap mod pw, vertical clamp to ph - 1.
  (func (export "buildMipLevel")
    (param $srcPtr i32)
    (param $dstPtr i32)
    (param $pw i32)
    (param $ph i32)
    (param $nw i32)
    (param $nh i32)
    (local $y i32)
    (local $x i32)
    (local $sy0 i32)
    (local $sy1 i32)
    (local $row0Ptr i32)
    (local $row1Ptr i32)
    (local $sx0 i32)
    (local $sx1 i32)
    (local $p00 i32)
    (local $p10 i32)
    (local $p01 i32)
    (local $p11 i32)
    (local $rb i32)
    (local $ga i32)
    (local $dOff i32)
    (local $phm1 i32)
    (local $rowBytes i32)

    (local.set $phm1 (i32.sub (local.get $ph) (i32.const 1)))
    (local.set $rowBytes (i32.shl (local.get $pw) (i32.const 2)))
    (local.set $dOff (local.get $dstPtr))

    (loop $yLoop
      (if (i32.lt_s (local.get $y) (local.get $nh))
        (then
          (local.set $sy0 (i32.shl (local.get $y) (i32.const 1)))
          (if (i32.gt_s (local.get $sy0) (local.get $phm1))
            (then (local.set $sy0 (local.get $phm1))))
          (local.set $sy1 (i32.add (local.get $sy0) (i32.const 1)))
          (if (i32.gt_s (local.get $sy1) (local.get $phm1))
            (then (local.set $sy1 (local.get $phm1))))
          (local.set $row0Ptr
            (i32.add (local.get $srcPtr) (i32.mul (local.get $sy0) (local.get $rowBytes))))
          (local.set $row1Ptr
            (i32.add (local.get $srcPtr) (i32.mul (local.get $sy1) (local.get $rowBytes))))

          (local.set $x (i32.const 0))
          (loop $xLoop
            (if (i32.lt_s (local.get $x) (local.get $nw))
              (then
                (local.set $sx0 (i32.rem_u (i32.shl (local.get $x) (i32.const 1)) (local.get $pw)))
                (local.set $sx1 (i32.rem_u (i32.add (local.get $sx0) (i32.const 1)) (local.get $pw)))
                (local.set $sx0 (i32.shl (local.get $sx0) (i32.const 2)))
                (local.set $sx1 (i32.shl (local.get $sx1) (i32.const 2)))

                (local.set $p00 (i32.load (i32.add (local.get $row0Ptr) (local.get $sx0))))
                (local.set $p10 (i32.load (i32.add (local.get $row0Ptr) (local.get $sx1))))
                (local.set $p01 (i32.load (i32.add (local.get $row1Ptr) (local.get $sx0))))
                (local.set $p11 (i32.load (i32.add (local.get $row1Ptr) (local.get $sx1))))

                (local.set $rb
                  (i32.and
                    (i32.shr_u
                      (i32.add
                        (i32.add
                          (i32.add
                            (i32.and (local.get $p00) (i32.const 0x00ff00ff))
                            (i32.and (local.get $p10) (i32.const 0x00ff00ff)))
                          (i32.add
                            (i32.and (local.get $p01) (i32.const 0x00ff00ff))
                            (i32.and (local.get $p11) (i32.const 0x00ff00ff))))
                        (i32.const 0x00020002))
                      (i32.const 2))
                    (i32.const 0x00ff00ff)))

                (local.set $ga
                  (i32.and
                    (i32.shr_u
                      (i32.add
                        (i32.add
                          (i32.add
                            (i32.and (i32.shr_u (local.get $p00) (i32.const 8)) (i32.const 0x00ff00ff))
                            (i32.and (i32.shr_u (local.get $p10) (i32.const 8)) (i32.const 0x00ff00ff)))
                          (i32.add
                            (i32.and (i32.shr_u (local.get $p01) (i32.const 8)) (i32.const 0x00ff00ff))
                            (i32.and (i32.shr_u (local.get $p11) (i32.const 8)) (i32.const 0x00ff00ff))))
                        (i32.const 0x00020002))
                      (i32.const 2))
                    (i32.const 0x00ff00ff)))

                (i32.store
                  (local.get $dOff)
                  (i32.or (local.get $rb) (i32.shl (local.get $ga) (i32.const 8))))
                (local.set $dOff (i32.add (local.get $dOff) (i32.const 4)))
                (local.set $x (i32.add (local.get $x) (i32.const 1)))
                (br $xLoop))))
          (local.set $y (i32.add (local.get $y) (i32.const 1)))
          (br $yLoop)))))
)

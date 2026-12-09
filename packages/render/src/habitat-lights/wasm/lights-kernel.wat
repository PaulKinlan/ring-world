;; Hand-written zero-import WebAssembly kernel for @arcward/render nocturnal habitat lights
;; (`packages/render/src/habitat-lights/placement.ts`, ?flags=habitat-lights, Refs #736).
;;
;; Strictly <= 4,096 bytes for synchronous compilation (`new WebAssembly.Module`)
;; across browser main threads, Web Workers, and Node, with fixed 1-page (64 KiB)
;; static linear memory (zero `memory.grow`, zero external imports).
;;
;; Static linear memory map (65,536 bytes total):
;;   0     .. 95     (96 B)     PALETTES_PTR      : 4 x 3 x f64 warm amber/gold/harbor/beacon RGB
;;   96    .. 127    (32 B)     STATE_PTR         : i32 resumeDu (+0), resumeDs (+4), hasMore (+8)
;;   128   .. 271    (144 B)    CFG_PTR           : 16 x f64 + 4 x i32 frame parameters
;;   512   .. 16895  (16,384 B) OUT_INSTANCES_PTR : up to 512 x 8 x f32 GPU instances (32 B each)
;;   16896 .. 29183  (12,288 B) CLUSTERS_PTR      : up to 256 x 6 x f64 candidate clusters (48 B each)
;;                              (+0: cs, +8: cu, +16: centerS, +24: centerU, +32: cTs0, +40: cS)
;;   33792 .. 34815  (1,024 B)  LAMPS_PTR         : up to 16 x 64 B candidate lamps
;;                              (+0: lTs0, +8: lS, +16: lampU, +24: u2, +32: u3,
;;                               +40: h3 i32, +44: lampIdx i32, +48: clusterKind i32)
;;   34816 .. 34943  (128 B)    LAMP_HEIGHTS_PTR  : up to 16 x f64 sampled ground elevations
(module
  ;; Fixed single 64 KiB static page — never grows.
  (memory (export "mem") 1 1)

  ;; Exact IEEE-754 little-endian f64 LAMP_PALETTES (verified via Node Float64Array):
  ;;   0: [1.0,  0.62, 0.21] warm sodium amber streetlamp
  ;;   1: [1.0,  0.72, 0.31] golden habitation window glow
  ;;   2: [0.98, 0.52, 0.16] deep harbor dock lantern
  ;;   3: [1.0,  0.68, 0.26] warm ridgeway trailhead beacon
  (data (i32.const 0)
    "\00\00\00\00\00\00\f0\3f\d7\a3\70\3d\0a\d7\e3\3f\e1\7a\14\ae\47\e1\ca\3f"
    "\00\00\00\00\00\00\f0\3f\0a\d7\a3\70\3d\0a\e7\3f\d7\a3\70\3d\0a\d7\d3\3f"
    "\5c\8f\c2\f5\28\5c\ef\3f\a4\70\3d\0a\d7\a3\e0\3f\7b\14\ae\47\e1\7a\c4\3f"
    "\00\00\00\00\00\00\f0\3f\c3\f5\28\5c\8f\c2\e5\3f\a4\70\3d\0a\d7\a3\d0\3f"
  )

  ;; Shared IEEE-754 finite test (`|x| < +inf`).
  (func $fin (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  ;; Exact 32-bit avalanche hash matching placement.ts `hashU32`.
  (func $hashU32 (export "hashU32") (param $x i32) (result i32)
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x7feb352d)))
    (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 15))))
    (local.set $x (i32.mul (local.get $x) (i32.const 0x846ca68b)))
    (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16)))
  )

  ;; Safe JS ToInt32 (`x | 0`) without trapping on large float64 cell indices.
  (func $toI32 (param $x f64) (result i32)
    (if (i32.eqz (call $fin (local.get $x)))
      (then (return (i32.const 0)))
    )
    (if (f64.lt (f64.abs (local.get $x)) (f64.const 4611686018427387904.0))
      (then (return (i32.wrap_i64 (i64.trunc_f64_s (local.get $x)))))
    )
    (i32.wrap_i64 (i64.trunc_f64_s (call $fmod (local.get $x) (f64.const 4294967296.0))))
  )

  ;; Pre-mixes seed ^ (cs * 0x9e3779b1) ^ (cu * 0x85ebca77) once per cell.
  (func $cellMix (param $seed i32) (param $cs f64) (param $cu f64) (result i32)
    (i32.xor
      (i32.xor (local.get $seed) (i32.mul (call $toI32 (local.get $cs)) (i32.const 0x9e3779b1)))
      (i32.mul (call $toI32 (local.get $cu)) (i32.const 0x85ebca77)))
  )

  (func $cellHash (param $mix i32) (param $salt i32) (result i32)
    (call $hashU32 (i32.xor (local.get $mix) (i32.mul (local.get $salt) (i32.const 0xc2b2ae3d))))
  )

  (func (export "hashLightCell") (param $seed i32) (param $cs f64) (param $cu f64) (param $salt i32) (result i32)
    (call $cellHash (call $cellMix (local.get $seed) (local.get $cs) (local.get $cu)) (local.get $salt))
  )

  (func $hashToUnit (param $h i32) (result f64)
    (f64.mul
      (f64.convert_i32_u (i32.and (local.get $h) (i32.const 0x00ffffff)))
      (f64.const 5.9604644775390625e-8))
  )

  (func $cellUnit (param $mix i32) (param $salt i32) (result f64)
    (call $hashToUnit (call $cellHash (local.get $mix) (local.get $salt)))
  )

  (func $smoothstep (param $edge0 f64) (param $edge1 f64) (param $x f64) (result f64)
    (local $t f64)
    (if (f64.le (local.get $edge1) (local.get $edge0))
      (then
        (return (select (f64.const 1.0) (f64.const 0.0) (f64.ge (local.get $x) (local.get $edge1))))
      )
    )
    (local.set $t
      (f64.div
        (f64.sub (local.get $x) (local.get $edge0))
        (f64.sub (local.get $edge1) (local.get $edge0))))
    (local.set $t (select (f64.const 1.0) (local.get $t) (f64.gt (local.get $t) (f64.const 1.0))))
    (local.set $t (select (f64.const 0.0) (local.get $t) (f64.lt (local.get $t) (f64.const 0.0))))
    (f64.mul (f64.mul (local.get $t) (local.get $t)) (f64.sub (f64.const 3.0) (f64.mul (f64.const 2.0) (local.get $t))))
  )

  (func (export "computeNightLightGain") (param $sunVis f64) (result f64)
    (if (i32.or (i32.eqz (call $fin (local.get $sunVis))) (f64.ge (local.get $sunVis) (f64.const 0.35)))
      (then (return (f64.const 0.0)))
    )
    (f64.sub
      (f64.const 1.0)
      (call $smoothstep
        (f64.const 0.04)
        (f64.const 0.35)
        (select (f64.const 0.0) (local.get $sunVis) (f64.lt (local.get $sunVis) (f64.const 0.0)))))
  )

  ;; Bit-exact IEEE-754 fmod(a, b) matching JavaScript `a % b` for all normal finite positive b.
  (func $fmod (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $diff f64)
    (local $ix i64)
    (local $iy i64)
    (local $hx i64)
    (local $hy i64)
    (local $ex i32)
    (local $ey i32)
    (local $n i32)
    (local $shift i32)

    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))

    (if (i32.eqz
          (i32.and (call $fin (local.get $ax)) (i32.and (call $fin (local.get $ay)) (f64.gt (local.get $ay) (f64.const 0.0)))))
      (then (return (f64.const nan)))
    )
    (if (f64.lt (local.get $ax) (local.get $ay))
      (then (return (local.get $a)))
    )
    (if (f64.eq (local.get $ax) (local.get $ay))
      (then (return (f64.copysign (f64.const 0.0) (local.get $a))))
    )
    (local.set $diff (f64.sub (local.get $ax) (local.get $ay)))
    (if (f64.lt (local.get $diff) (local.get $ay))
      (then (return (f64.copysign (local.get $diff) (local.get $a))))
    )

    (local.set $ix (i64.reinterpret_f64 (local.get $ax)))
    (local.set $iy (i64.reinterpret_f64 (local.get $ay)))
    (local.set $ex (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $ix) (i64.const 52))) (i32.const 1023)))
    (local.set $hx (i64.or (i64.and (local.get $ix) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))
    (local.set $ey (i32.sub (i32.wrap_i64 (i64.shr_u (local.get $iy) (i64.const 52))) (i32.const 1023)))
    (local.set $hy (i64.or (i64.and (local.get $iy) (i64.const 0x000fffffffffffff)) (i64.const 0x0010000000000000)))

    (local.set $n (i32.sub (local.get $ex) (local.get $ey)))
    (loop $divLoop
      (if (i64.ge_u (local.get $hx) (local.get $hy))
        (then
          (local.set $hx (i64.sub (local.get $hx) (local.get $hy)))
          (if (i64.eqz (local.get $hx))
            (then (return (f64.copysign (f64.const 0.0) (local.get $a))))
          )
        )
      )
      (if (i32.gt_s (local.get $n) (i32.const 0))
        (then
          (local.set $hx (i64.shl (local.get $hx) (i64.const 1)))
          (local.set $n (i32.sub (local.get $n) (i32.const 1)))
          (br $divLoop)
        )
      )
    )

    (local.set $shift (i32.sub (i32.wrap_i64 (i64.clz (local.get $hx))) (i32.const 11)))
    (local.set $hx (i64.shl (local.get $hx) (i64.extend_i32_u (local.get $shift))))
    (local.set $ey (i32.sub (local.get $ey) (local.get $shift)))

    (f64.copysign
      (f64.reinterpret_i64
        (i64.or
          (i64.shl (i64.extend_i32_u (i32.add (local.get $ey) (i32.const 1023))) (i64.const 52))
          (i64.and (local.get $hx) (i64.const 0x000fffffffffffff))))
      (local.get $a))
  )

  ;; Exact `@arcward/core` `floorMod(a, n)` in [0, n).
  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64)
    (local $w f64)
    (local.set $r (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (return (select (f64.const 0.0) (local.get $w) (f64.ge (local.get $w) (local.get $n))))
      )
    )
    (local.get $r)
  )

  ;; Shared half-period wrap helper: wraps v into (-mod/2, mod/2] (negInc=1) or [-mod/2, mod/2] (negInc=0).
  (func $wrapHalf (param $v f64) (param $mod f64) (param $negInc i32) (result f64)
    (local $half f64)
    (local.set $half (f64.mul (local.get $mod) (f64.const 0.5)))
    (if (f64.gt (local.get $v) (local.get $half))
      (then (return (f64.sub (local.get $v) (local.get $mod))))
    )
    (if (select
          (f64.le (local.get $v) (f64.neg (local.get $half)))
          (f64.lt (local.get $v) (f64.neg (local.get $half)))
          (local.get $negInc))
      (then (return (f64.add (local.get $v) (local.get $mod))))
    )
    (local.get $v)
  )

  ;; Exact mirror of `packages/render/src/sky/oneill.ts` `isOneillWindowStrip(pairs, sNorm)`.
  (func $isOneillWindowStrip (param $pairs i32) (param $sNorm f64) (result i32)
    (if (i32.or (i32.le_s (local.get $pairs) (i32.const 0)) (i32.eqz (call $fin (local.get $sNorm))))
      (then (return (i32.const 0)))
    )
    (f64.ge
      (call $floorMod
        (f64.mul (call $floorMod (local.get $sNorm) (f64.const 1.0)) (f64.convert_i32_s (local.get $pairs)))
        (f64.const 1.0))
      (f64.const 0.5))
  )

  ;; Exact mirror of `placement.ts` `isExcludedWindowStrip(ring, worldS, marginM)`.
  (func $isExcludedWindowStrip (export "isExcludedWindowStrip")
    (param $pairs i32)
    (param $C f64)
    (param $worldS f64)
    (param $marginM f64)
    (result i32)

    (local $sNorm f64)
    (local $dNorm f64)

    (if (i32.or (i32.eqz (call $fin (local.get $C))) (f64.le (local.get $C) (f64.const 0.0)))
      (then (return (i32.const 1)))
    )
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (local.set $sNorm (f64.div (call $floorMod (local.get $worldS) (local.get $C)) (local.get $C)))
    (if (call $isOneillWindowStrip (local.get $pairs) (local.get $sNorm))
      (then (return (i32.const 1)))
    )
    (if (f64.gt (local.get $marginM) (f64.const 0.0))
      (then
        (local.set $dNorm (f64.div (local.get $marginM) (local.get $C)))
        (if (i32.or
              (call $isOneillWindowStrip (local.get $pairs) (f64.add (local.get $sNorm) (local.get $dNorm)))
              (call $isOneillWindowStrip (local.get $pairs) (f64.sub (local.get $sNorm) (local.get $dNorm))))
          (then (return (i32.const 1)))
        )
      )
    )
    (i32.const 0)
  )

  ;; Exact mirror of `packages/render/src/frame/view.ts` `deltaAlong(ats0, as, bts0, bs, C)`.
  (func $deltaAlong
    (param $ats0 f64)
    (param $as f64)
    (param $bts0 f64)
    (param $bs f64)
    (param $C f64)
    (result f64)

    (local $tiles f64)
    (local $dt f64)
    (local $d f64)

    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (if (i32.or (i32.eqz (call $fin (local.get $tiles))) (f64.le (local.get $tiles) (f64.const 0.0)))
      (then (return (f64.const 0.0)))
    )
    (local.set $dt
      (call $wrapHalf
        (call $fmod (f64.sub (local.get $bts0) (local.get $ats0)) (local.get $tiles))
        (local.get $tiles)
        (i32.const 0)))
    (local.set $d
      (call $wrapHalf
        (call $fmod
          (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bs) (local.get $as)))
          (local.get $C))
        (local.get $C)
        (i32.const 1)))
    (select (local.get $d) (f64.const 0.0) (call $fin (local.get $d)))
  )

  ;; Compact <= 1 ULP sin/cos for x in [0, 2*pi] (isCos=0 -> sin, isCos=1 -> cos).
  (func $trig (param $x f64) (param $isCos i32) (result f64)
    (local $nf f64)
    (local $r f64)
    (local $z f64)
    (local $q i32)
    (local $val f64)

    (local.set $nf
      (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0.63661977236758134308)) (f64.const 0.5))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $x) (f64.mul (local.get $nf) (f64.const 1.57079632673412561417e+00)))
        (f64.mul (local.get $nf) (f64.const 6.07710050650619224932e-11))))
    (local.set $z (f64.mul (local.get $r) (local.get $r)))
    (local.set $q
      (i32.and (i32.add (i32.trunc_f64_s (local.get $nf)) (local.get $isCos)) (i32.const 3)))

    (if (i32.eqz (i32.and (local.get $q) (i32.const 1)))
      (then
        (local.set $val
          (f64.add (local.get $r)
            (f64.mul (f64.mul (local.get $r) (local.get $z))
              (f64.add (f64.const -1.66666666666666324348e-01)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 8.33333333332248946124e-03)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const -1.98412698298579493134e-04)
                        (f64.mul (local.get $z)
                          (f64.add (f64.const 2.75573137070700676789e-06)
                            (f64.mul (local.get $z)
                              (f64.add (f64.const -2.50507602534068634195e-08)
                                (f64.mul (local.get $z) (f64.const 1.58969099521155010221e-10))))))))))))))
      )
      (else
        (local.set $val
          (f64.add (f64.const 1.0)
            (f64.mul (local.get $z)
              (f64.add (f64.const -0.5)
                (f64.mul (local.get $z)
                  (f64.add (f64.const 4.16666666666666019037e-02)
                    (f64.mul (local.get $z)
                      (f64.add (f64.const -1.38888888888741095749e-03)
                        (f64.mul (local.get $z)
                          (f64.add (f64.const 2.48015872894767294178e-05)
                            (f64.mul (local.get $z)
                              (f64.add (f64.const -2.75573143513906633035e-07)
                                (f64.mul (local.get $z)
                                  (f64.add (f64.const 2.08757232129817482790e-09)
                                    (f64.mul (local.get $z) (f64.const -1.13596475577881948265e-11))))))))))))))))
      )
    )
    (select (f64.neg (local.get $val)) (local.get $val) (i32.ge_u (local.get $q) (i32.const 2)))
  )

  ;; Stage 1: Scans (duCell, dsCell) from (startDu, startDs) using frame params at CFG_PTR (128).
  ;; Writes up to maxClusters x 48 B into CLUSTERS_PTR (16896) and resume cursor into STATE_PTR (96).
  (func $scanCandidateClusters (export "scanCandidateClusters")
    (param $startDu i32)
    (param $startDs i32)
    (param $maxClusters i32)
    (result i32)

    (local $C f64)
    (local $halfSafeW f64)
    (local $cellsAround f64)
    (local $radiusS i32)
    (local $duCell i32)
    (local $dsCell i32)
    (local $firstRow i32)
    (local $cu f64)
    (local $cs f64)
    (local $mix i32)
    (local $maxHorizSq f64)
    (local $compactEven i32)
    (local $centerS f64)
    (local $centerU f64)
    (local $cTs0 f64)
    (local $cS f64)
    (local $cDs f64)
    (local $cDu f64)
    (local $cHorizSq f64)
    (local $count i32)
    (local $outPtr i32)

    (local.set $C (f64.load offset=128 (i32.const 0)))
    (local.set $halfSafeW (f64.load offset=136 (i32.const 0)))
    (local.set $cellsAround (f64.load offset=168 (i32.const 0)))
    (local.set $radiusS (i32.load offset=264 (i32.const 0)))

    (local.set $cDs (f64.add (f64.load offset=152 (i32.const 0)) (f64.const 160.0)))
    (local.set $maxHorizSq (f64.mul (local.get $cDs) (local.get $cDs)))
    (local.set $compactEven
      (i32.and
        (f64.le (local.get $cellsAround) (f64.convert_i32_s (i32.shl (local.get $radiusS) (i32.const 1))))
        (f64.eq (call $fmod (local.get $cellsAround) (f64.const 2.0)) (f64.const 0.0))))

    (local.set $count (i32.const 0))
    (local.set $outPtr (i32.const 16896))
    (local.set $duCell (local.get $startDu))
    (local.set $firstRow (i32.const 1))
    (i32.store offset=104 (i32.const 0) (i32.const 0))

    (block $done
      (loop $uLoop
        (br_if $done (i32.gt_s (local.get $duCell) (i32.load offset=268 (i32.const 0))))

        (local.set $cu (f64.add (f64.load offset=224 (i32.const 0)) (f64.convert_i32_s (local.get $duCell))))
        (if (f64.le
              (f64.abs (f64.mul (f64.add (local.get $cu) (f64.const 0.5)) (f64.const 896.0)))
              (f64.add (local.get $halfSafeW) (f64.const 448.0)))
          (then
            (local.set $dsCell
              (select (local.get $startDs) (i32.sub (i32.const 0) (local.get $radiusS)) (local.get $firstRow)))

            (loop $sLoop
              (if (i32.le_s (local.get $dsCell) (local.get $radiusS))
                (then
                  (block $nextCell
                    (br_if $nextCell
                      (i32.and (local.get $compactEven) (i32.eq (local.get $dsCell) (local.get $radiusS))))

                    (local.set $cs
                      (call $floorMod
                        (f64.add (f64.load offset=216 (i32.const 0)) (f64.convert_i32_s (local.get $dsCell)))
                        (local.get $cellsAround)))
                    (local.set $mix (call $cellMix (i32.load offset=256 (i32.const 0)) (local.get $cs) (local.get $cu)))

                    (br_if $nextCell (f64.ge (call $cellUnit (local.get $mix) (i32.const 13)) (f64.const 0.22)))

                    (local.set $centerS
                      (call $floorMod
                        (f64.mul
                          (f64.add (local.get $cs)
                            (f64.add (f64.const 0.14) (f64.mul (call $cellUnit (local.get $mix) (i32.const 29)) (f64.const 0.72))))
                          (f64.load offset=176 (i32.const 0)))
                        (local.get $C)))
                    (local.set $centerU
                      (f64.mul
                        (f64.add (local.get $cu)
                          (f64.add (f64.const 0.14) (f64.mul (call $cellUnit (local.get $mix) (i32.const 43)) (f64.const 0.72))))
                        (f64.const 896.0)))
                    (br_if $nextCell (f64.gt (f64.abs (local.get $centerU)) (local.get $halfSafeW)))

                    (br_if $nextCell
                      (call $isExcludedWindowStrip (i32.load offset=260 (i32.const 0)) (local.get $C) (local.get $centerS) (f64.const 95.0)))

                    (local.set $cTs0 (f64.floor (f64.div (local.get $centerS) (f64.const 64.0))))
                    (local.set $cS (f64.sub (local.get $centerS) (f64.mul (local.get $cTs0) (f64.const 64.0))))
                    (local.set $cDs
                      (call $deltaAlong
                        (f64.load offset=184 (i32.const 0))
                        (f64.load offset=192 (i32.const 0))
                        (local.get $cTs0)
                        (local.get $cS)
                        (local.get $C)))
                    (local.set $cDu (f64.sub (local.get $centerU) (f64.load offset=200 (i32.const 0))))
                    (local.set $cHorizSq
                      (f64.add (f64.mul (local.get $cDs) (local.get $cDs)) (f64.mul (local.get $cDu) (local.get $cDu))))
                    (br_if $nextCell (f64.gt (local.get $cHorizSq) (local.get $maxHorizSq)))

                    (if (f64.gt (local.get $cHorizSq) (f64.const 25600.0))
                      (then
                        (br_if $nextCell
                          (f64.lt
                            (f64.div
                              (f64.add
                                (f64.mul (local.get $cDs) (f64.load offset=232 (i32.const 0)))
                                (f64.mul (local.get $cDu) (f64.load offset=240 (i32.const 0))))
                              (f64.sqrt (local.get $cHorizSq)))
                            (f64.load offset=248 (i32.const 0))))
                      )
                    )

                    (if (i32.ge_s (local.get $count) (local.get $maxClusters))
                      (then
                        (i32.store offset=96 (i32.const 0) (local.get $duCell))
                        (i32.store offset=100 (i32.const 0) (local.get $dsCell))
                        (i32.store offset=104 (i32.const 0) (i32.const 1))
                        (br $done)
                      )
                    )

                    (f64.store offset=0 (local.get $outPtr) (local.get $cs))
                    (f64.store offset=8 (local.get $outPtr) (local.get $cu))
                    (f64.store offset=16 (local.get $outPtr) (local.get $centerS))
                    (f64.store offset=24 (local.get $outPtr) (local.get $centerU))
                    (f64.store offset=32 (local.get $outPtr) (local.get $cTs0))
                    (f64.store offset=40 (local.get $outPtr) (local.get $cS))
                    (local.set $outPtr (i32.add (local.get $outPtr) (i32.const 48)))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                  )

                  (local.set $dsCell (i32.add (local.get $dsCell) (i32.const 1)))
                  (br $sLoop)
                )
              )
            )
          )
        )

        (local.set $firstRow (i32.const 0))
        (local.set $duCell (i32.add (local.get $duCell) (i32.const 1)))
        (br $uLoop)
      )
    )

    (local.get $count)
  )

  ;; Stage 2: Expands cluster at CLUSTERS_PTR + clusterIdx*48 into up to 16 candidate lamps at LAMPS_PTR (33792).
  (func $expandClusterLamps (export "expandClusterLamps")
    (param $clusterIdx i32)
    (param $centerH f64)
    (param $hN f64)
    (param $hS f64)
    (param $hE f64)
    (param $hW f64)
    (result i32)

    (local $cPtr i32)
    (local $C f64)
    (local $centerS f64)
    (local $centerU f64)
    (local $maxSlope f64)
    (local $clusterKind i32)
    (local $mix i32)
    (local $lampCountHash i32)
    (local $lampCount i32)
    (local $spreadM f64)
    (local $cosTrail f64)
    (local $sinTrail f64)
    (local $denom f64)
    (local $i i32)
    (local $saltBase i32)
    (local $h3 i32)
    (local $u1 f64)
    (local $u2 f64)
    (local $along f64)
    (local $wiggle f64)
    (local $offS f64)
    (local $offU f64)
    (local $lampS f64)
    (local $lampU f64)
    (local $lTs0 f64)
    (local $candCount i32)
    (local $lPtr i32)

    (local.set $along (f64.div (f64.const 1.0) (f64.const 56.0)))
    (local.set $maxSlope
      (f64.max
        (f64.mul (f64.abs (f64.sub (local.get $hN) (local.get $hS))) (local.get $along))
        (f64.mul (f64.abs (f64.sub (local.get $hE) (local.get $hW))) (local.get $along))))
    (if (f64.gt (local.get $maxSlope) (f64.const 0.58))
      (then (return (i32.const 0)))
    )

    (local.set $cPtr (i32.add (i32.const 16896) (i32.mul (local.get $clusterIdx) (i32.const 48))))
    (local.set $C (f64.load offset=128 (i32.const 0)))
    (local.set $mix
      (call $cellMix
        (i32.load offset=256 (i32.const 0))
        (f64.load offset=0 (local.get $cPtr))
        (f64.load offset=8 (local.get $cPtr))))
    (local.set $centerS (f64.load offset=16 (local.get $cPtr)))
    (local.set $centerU (f64.load offset=24 (local.get $cPtr)))

    (if (i32.and (f64.le (local.get $centerH) (f64.const 22.0)) (f64.le (local.get $maxSlope) (f64.const 0.34)))
      (then (local.set $clusterKind (i32.const 0)))
      (else
        (local.set $clusterKind
          (select (i32.const 1) (i32.const 2)
            (i32.and (f64.le (local.get $centerH) (f64.const 165.0)) (f64.le (local.get $maxSlope) (f64.const 0.28)))))
      )
    )

    (local.set $lampCountHash (call $cellHash (local.get $mix) (i32.const 61)))

    (if (i32.eqz (local.get $clusterKind))
      (then
        (local.set $lampCount (i32.add (i32.const 10) (i32.rem_u (local.get $lampCountHash) (i32.const 7))))
        (local.set $spreadM (f64.const 135.0))
      )
      (else
        (if (i32.eq (local.get $clusterKind) (i32.const 1))
          (then
            (local.set $lampCount (i32.add (i32.const 9) (i32.and (local.get $lampCountHash) (i32.const 7))))
            (local.set $spreadM (f64.const 155.0))
          )
          (else
            (local.set $lampCount (i32.add (i32.const 4) (i32.and (local.get $lampCountHash) (i32.const 3))))
            (local.set $spreadM (f64.const 110.0))
            (local.set $wiggle (f64.mul (call $cellUnit (local.get $mix) (i32.const 79)) (f64.const 6.283185307179586)))
            (local.set $cosTrail (call $trig (local.get $wiggle) (i32.const 1)))
            (local.set $sinTrail (call $trig (local.get $wiggle) (i32.const 0)))
            (local.set $denom
              (f64.convert_i32_s
                (select (i32.const 1) (i32.sub (local.get $lampCount) (i32.const 1)) (i32.le_s (local.get $lampCount) (i32.const 2)))))
          )
        )
      )
    )

    (local.set $candCount (i32.const 0))
    (local.set $lPtr (i32.const 33792))
    (local.set $i (i32.const 0))

    (loop $lampLoop
      (if (i32.lt_s (local.get $i) (local.get $lampCount))
        (then
          (block $nextLamp
            (local.set $saltBase (i32.mul (local.get $i) (i32.const 17)))
            (local.set $u1 (call $cellUnit (local.get $mix) (i32.add (i32.const 101) (local.get $saltBase))))
            (local.set $u2 (call $cellUnit (local.get $mix) (i32.add (i32.const 103) (local.get $saltBase))))
            (local.set $h3 (call $cellHash (local.get $mix) (i32.add (i32.const 107) (local.get $saltBase))))

            (if (i32.eq (local.get $clusterKind) (i32.const 2))
              (then
                (local.set $along
                  (f64.mul
                    (f64.mul
                      (f64.sub (f64.div (f64.convert_i32_s (local.get $i)) (local.get $denom)) (f64.const 0.5))
                      (local.get $spreadM))
                    (f64.const 1.7)))
                (local.set $wiggle (f64.mul (f64.sub (local.get $u1) (f64.const 0.5)) (f64.const 26.0)))
                (local.set $offS
                  (f64.sub (f64.mul (local.get $along) (local.get $cosTrail)) (f64.mul (local.get $wiggle) (local.get $sinTrail))))
                (local.set $offU
                  (f64.add (f64.mul (local.get $along) (local.get $sinTrail)) (f64.mul (local.get $wiggle) (local.get $cosTrail))))
              )
              (else
                (local.set $along (f64.mul (local.get $u1) (f64.const 6.283185307179586)))
                (local.set $wiggle (f64.mul (f64.sqrt (local.get $u2)) (local.get $spreadM)))
                (local.set $offS (f64.mul (call $trig (local.get $along) (i32.const 1)) (local.get $wiggle)))
                (local.set $offU (f64.mul (call $trig (local.get $along) (i32.const 0)) (local.get $wiggle)))
              )
            )

            (local.set $lampS (call $floorMod (f64.add (local.get $centerS) (local.get $offS)) (local.get $C)))
            (local.set $lampU (f64.add (local.get $centerU) (local.get $offU)))
            (br_if $nextLamp (f64.gt (f64.abs (local.get $lampU)) (f64.load offset=136 (i32.const 0))))
            (br_if $nextLamp
              (call $isExcludedWindowStrip (i32.load offset=260 (i32.const 0)) (local.get $C) (local.get $lampS) (f64.const 16.0)))

            (local.set $lTs0 (f64.floor (f64.div (local.get $lampS) (f64.const 64.0))))

            (f64.store offset=0 (local.get $lPtr) (local.get $lTs0))
            (f64.store offset=8 (local.get $lPtr) (f64.sub (local.get $lampS) (f64.mul (local.get $lTs0) (f64.const 64.0))))
            (f64.store offset=16 (local.get $lPtr) (local.get $lampU))
            (f64.store offset=24 (local.get $lPtr) (local.get $u2))
            (f64.store offset=32 (local.get $lPtr) (call $hashToUnit (local.get $h3)))
            (i32.store offset=40 (local.get $lPtr) (local.get $h3))
            (i32.store offset=44 (local.get $lPtr) (local.get $i))
            (i32.store offset=48 (local.get $lPtr) (local.get $clusterKind))

            (local.set $lPtr (i32.add (local.get $lPtr) (i32.const 64)))
            (local.set $candCount (i32.add (local.get $candCount) (i32.const 1)))
          )

          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $lampLoop)
        )
      )
    )

    (local.get $candCount)
  )

  ;; Stage 3: Packs lamps [startIdx..endIdx) from LAMPS_PTR + LAMP_HEIGHTS_PTR into OUT_INSTANCES_PTR (512).
  (func $packClusterLamps (export "packClusterLamps")
    (param $startIdx i32)
    (param $endIdx i32)
    (param $outCount i32)
    (param $maxOut i32)
    (result i32)

    (local $maxDist f64)
    (local $maxDistSq f64)
    (local $j i32)
    (local $count i32)
    (local $lPtr i32)
    (local $oPtr i32)
    (local $lampGroundH f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $dist3dSq f64)
    (local $distFade f64)
    (local $u3 f64)
    (local $h3 i32)
    (local $lampIdx i32)
    (local $clusterKind i32)
    (local $palIdx i32)
    (local $palPtr i32)
    (local $isBeacon i32)
    (local $intensity f64)

    (local.set $maxDist (f64.load offset=152 (i32.const 0)))
    (local.set $maxDistSq (f64.mul (local.get $maxDist) (local.get $maxDist)))

    (local.set $count (local.get $outCount))
    (local.set $j (local.get $startIdx))
    (local.set $lPtr (i32.add (i32.const 33792) (i32.shl (local.get $j) (i32.const 6))))
    (local.set $oPtr (i32.add (i32.const 512) (i32.shl (local.get $count) (i32.const 5))))

    (block $done
      (loop $packLoop
        (br_if $done (i32.ge_s (local.get $j) (local.get $endIdx)))
        (br_if $done (i32.ge_s (local.get $count) (local.get $maxOut)))

        (block $next
          (local.set $lampGroundH
            (f64.load (i32.add (i32.const 34816) (i32.shl (local.get $j) (i32.const 3)))))
          (br_if $next
            (i32.or
              (i32.eqz (call $fin (local.get $lampGroundH)))
              (i32.or
                (f64.le (local.get $lampGroundH) (f64.const 0.6))
                (f64.gt (local.get $lampGroundH) (f64.load offset=144 (i32.const 0))))))

          (local.set $ds
            (call $deltaAlong
              (f64.load offset=184 (i32.const 0))
              (f64.load offset=192 (i32.const 0))
              (f64.load offset=0 (local.get $lPtr))
              (f64.load offset=8 (local.get $lPtr))
              (f64.load offset=128 (i32.const 0))))
          (local.set $du (f64.sub (f64.load offset=16 (local.get $lPtr)) (f64.load offset=200 (i32.const 0))))
          (local.set $dh (f64.sub (f64.add (local.get $lampGroundH) (f64.const 3.6)) (f64.load offset=208 (i32.const 0))))
          (local.set $dist3dSq
            (f64.add
              (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du)))
              (f64.mul (local.get $dh) (local.get $dh))))
          (br_if $next (f64.gt (local.get $dist3dSq) (local.get $maxDistSq)))

          (local.set $distFade
            (f64.sub
              (f64.const 1.0)
              (call $smoothstep (f64.load offset=160 (i32.const 0)) (local.get $maxDist) (f64.sqrt (local.get $dist3dSq)))))
          (br_if $next (f64.le (local.get $distFade) (f64.const 0.015)))

          (local.set $u3 (f64.load offset=32 (local.get $lPtr)))
          (local.set $h3 (i32.load offset=40 (local.get $lPtr)))
          (local.set $lampIdx (i32.load offset=44 (local.get $lPtr)))
          (local.set $clusterKind (i32.load offset=48 (local.get $lPtr)))

          (if (i32.eqz (local.get $clusterKind))
            (then
              (local.set $palIdx
                (select (i32.const 2) (i32.rem_u (local.get $h3) (i32.const 3)) (i32.eqz (local.get $lampIdx))))
            )
            (else
              (local.set $palIdx
                (select (i32.const 3) (i32.and (local.get $h3) (i32.const 3)) (i32.eq (local.get $clusterKind) (i32.const 2))))
            )
          )

          (local.set $palPtr (i32.mul (local.get $palIdx) (i32.const 24)))
          (local.set $isBeacon
            (i32.and
              (i32.eqz (local.get $lampIdx))
              (i32.or (i32.eqz (local.get $clusterKind)) (i32.eq (local.get $clusterKind) (i32.const 2)))))
          (local.set $intensity
            (f64.mul
              (select
                (f64.const 1.55)
                (f64.add (f64.const 0.78) (f64.mul (local.get $u3) (f64.const 0.52)))
                (local.get $isBeacon))
              (local.get $distFade)))

          (f32.store offset=0 (local.get $oPtr) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $oPtr) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $oPtr)
            (f32.demote_f64
              (f64.add
                (local.get $lampGroundH)
                (select
                  (f64.const 6.8)
                  (f64.add (f64.const 2.6) (f64.mul (f64.load offset=24 (local.get $lPtr)) (f64.const 3.4)))
                  (local.get $isBeacon)))))
          (f32.store offset=12 (local.get $oPtr)
            (f32.demote_f64
              (select
                (f64.add (f64.const 4.4) (f64.mul (local.get $u3) (f64.const 1.4)))
                (f64.add (f64.const 2.1) (f64.mul (local.get $u3) (f64.const 1.7)))
                (local.get $isBeacon))))
          (f32.store offset=16 (local.get $oPtr)
            (f32.demote_f64 (f64.mul (f64.load offset=0 (local.get $palPtr)) (local.get $intensity))))
          (f32.store offset=20 (local.get $oPtr)
            (f32.demote_f64 (f64.mul (f64.load offset=8 (local.get $palPtr)) (local.get $intensity))))
          (f32.store offset=24 (local.get $oPtr)
            (f32.demote_f64 (f64.mul (f64.load offset=16 (local.get $palPtr)) (local.get $intensity))))
          (f32.store offset=28 (local.get $oPtr)
            (f32.demote_f64
              (call $hashToUnit (call $hashU32 (i32.xor (local.get $h3) (i32.const 0x6c8e9cf5))))))

          (local.set $count (i32.add (local.get $count) (i32.const 1)))
          (local.set $oPtr (i32.add (local.get $oPtr) (i32.const 32)))
        )

        (local.set $lPtr (i32.add (local.get $lPtr) (i32.const 64)))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $packLoop)
      )
    )

    (local.get $count)
  )

  ;; Single-call uniform-elevation pass running Stage 1 + 2 + 3 entirely inside WASM.
  (func (export "packUniformHeight") (param $uniformH f64) (param $maxOut i32) (result i32)
    (local $duStart i32)
    (local $dsStart i32)
    (local $clusterCount i32)
    (local $k i32)
    (local $candCount i32)
    (local $count i32)
    (local $j i32)

    (if (i32.or
          (i32.le_s (local.get $maxOut) (i32.const 0))
          (i32.or
            (i32.eqz (call $fin (local.get $uniformH)))
            (i32.or
              (f64.le (local.get $uniformH) (f64.const 1.2))
              (f64.gt (local.get $uniformH) (f64.load offset=144 (i32.const 0))))))
      (then (return (i32.const 0)))
    )

    (local.set $j (i32.const 0))
    (loop $fillH
      (f64.store (i32.add (i32.const 34816) (i32.shl (local.get $j) (i32.const 3))) (local.get $uniformH))
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $fillH (i32.lt_s (local.get $j) (i32.const 16)))
    )

    (local.set $duStart (i32.sub (i32.const 0) (i32.load offset=268 (i32.const 0))))
    (local.set $dsStart (i32.sub (i32.const 0) (i32.load offset=264 (i32.const 0))))
    (local.set $count (i32.const 0))

    (loop $chunkLoop
      (local.set $clusterCount
        (call $scanCandidateClusters (local.get $duStart) (local.get $dsStart) (i32.const 256)))

      (local.set $k (i32.const 0))
      (loop $cLoop
        (if (i32.and (i32.lt_s (local.get $k) (local.get $clusterCount)) (i32.lt_s (local.get $count) (local.get $maxOut)))
          (then
            (local.set $candCount
              (call $expandClusterLamps
                (local.get $k)
                (local.get $uniformH)
                (local.get $uniformH)
                (local.get $uniformH)
                (local.get $uniformH)
                (local.get $uniformH)))
            (if (i32.gt_s (local.get $candCount) (i32.const 0))
              (then
                (local.set $count
                  (call $packClusterLamps (i32.const 0) (local.get $candCount) (local.get $count) (local.get $maxOut)))
              )
            )
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $cLoop)
          )
        )
      )

      (if (i32.and (i32.ne (i32.load offset=104 (i32.const 0)) (i32.const 0)) (i32.lt_s (local.get $count) (local.get $maxOut)))
        (then
          (local.set $duStart (i32.load offset=96 (i32.const 0)))
          (local.set $dsStart (i32.load offset=100 (i32.const 0)))
          (br $chunkLoop)
        )
      )
    )

    (local.get $count)
  )
)

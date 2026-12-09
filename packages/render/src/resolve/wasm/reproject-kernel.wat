(module
  ;; Fixed 1-page (65,536 B) linear memory layout (`0` imports, `0` memory.grow):
  ;;   0..127     : matA (16 x f64: invViewProj or viewProj)
  ;;   128..255   : matB (16 x f64: prevViewProj)
  ;;   256..511   : dynres samples (32 x f64)
  ;;   512..767   : dynres sorted  (32 x f64)
  ;;   768..1023  : scalar out[0..31] (32 x f64)
  ;;   1024..65535: chunked batch streaming arena
  (memory (export "mem") 1 1)

  ;; Helper: clamps f64 to [0, 60000], mapping NaN/-Inf -> 0 and +Inf -> 60000 (`sane`).
  (func $clampChan (param $v f64) (result f64)
    (if (result f64) (f64.eq (f64.sub (local.get $v) (local.get $v)) (f64.const 0))
      (then
        (f64.min (f64.max (local.get $v) (f64.const 0)) (f64.const 60000))
      )
      (else
        (select (f64.const 60000) (f64.const 0) (f64.gt (local.get $v) (f64.const 0)))
      )
    )
  )

  ;; Helper: reversible Karis tone map c / (1 + max(0, c) / 8) (`toneFwd`).
  ;; Writes RGB result to $outPtr (3 x f64).
  (func $toneFwdTo (param $r f64) (param $g f64) (param $b f64) (param $outPtr i32)
    (local $k f64)
    (local.set $k
      (f64.div
        (f64.const 1)
        (f64.add
          (f64.const 1)
          (f64.div
            (f64.max (f64.max (f64.const 0) (local.get $r)) (f64.max (local.get $g) (local.get $b)))
            (f64.const 8)
          )
        )
      )
    )
    (f64.store (local.get $outPtr) (f64.mul (local.get $r) (local.get $k)))
    (f64.store offset=8 (local.get $outPtr) (f64.mul (local.get $g) (local.get $k)))
    (f64.store offset=16 (local.get $outPtr) (f64.mul (local.get $b) (local.get $k)))
  )

  ;; Helper: linear RGB -> YCoCg (`rgbToYCoCg`) written to $outPtr (3 x f64).
  (func $rgbToYCoCgTo (param $r f64) (param $g f64) (param $b f64) (param $outPtr i32)
    (f64.store
      (local.get $outPtr)
      (f64.add
        (f64.add (f64.mul (f64.const 0.25) (local.get $r)) (f64.mul (f64.const 0.5) (local.get $g)))
        (f64.mul (f64.const 0.25) (local.get $b))
      )
    )
    (f64.store
      offset=8
      (local.get $outPtr)
      (f64.sub (f64.mul (f64.const 0.5) (local.get $r)) (f64.mul (f64.const 0.5) (local.get $b)))
    )
    (f64.store
      offset=16
      (local.get $outPtr)
      (f64.sub
        (f64.add (f64.mul (f64.const -0.25) (local.get $r)) (f64.mul (f64.const 0.5) (local.get $g)))
        (f64.mul (f64.const 0.25) (local.get $b))
      )
    )
  )

  ;; Helper: toWork core writing YCoCg to $outPtr.
  (func $toWorkTo (param $r f64) (param $g f64) (param $b f64) (param $expNow f64) (param $outPtr i32)
    (local $safeExp f64)
    (local $sr f64)
    (local $sg f64)
    (local $sb f64)
    (local $k f64)
    (local.set $safeExp
      (if (result f64) (i32.and (f64.eq (f64.sub (local.get $expNow) (local.get $expNow)) (f64.const 0)) (f64.gt (local.get $expNow) (f64.const 0)))
        (then (local.get $expNow))
        (else (f64.const 1e-6))
      )
    )
    (local.set $sr (f64.mul (call $clampChan (local.get $r)) (local.get $safeExp)))
    (local.set $sg (f64.mul (call $clampChan (local.get $g)) (local.get $safeExp)))
    (local.set $sb (f64.mul (call $clampChan (local.get $b)) (local.get $safeExp)))
    (local.set $k
      (f64.div
        (f64.const 1)
        (f64.add
          (f64.const 1)
          (f64.div
            (f64.max (f64.max (f64.const 0) (local.get $sr)) (f64.max (local.get $sg) (local.get $sb)))
            (f64.const 8)
          )
        )
      )
    )
    (call $rgbToYCoCgTo
      (f64.mul (local.get $sr) (local.get $k))
      (f64.mul (local.get $sg) (local.get $k))
      (f64.mul (local.get $sb) (local.get $k))
      (local.get $outPtr)
    )
  )

  ;; Helper: fromWork core writing bounded linear HDR RGB to $outPtr.
  (func $fromWorkTo (param $y f64) (param $co f64) (param $cg f64) (param $invExp f64) (param $outPtr i32)
    (local $safeInv f64)
    (local $sy f64)
    (local $sco f64)
    (local $scg f64)
    (local $r f64)
    (local $g f64)
    (local $b f64)
    (local $cap f64)
    (local $k f64)
    (local.set $safeInv
      (if (result f64) (i32.and (f64.eq (f64.sub (local.get $invExp) (local.get $invExp)) (f64.const 0)) (f64.gt (local.get $invExp) (f64.const 0)))
        (then (local.get $invExp))
        (else (f64.const 0))
      )
    )
    (local.set $sy (select (local.get $y) (f64.const 0) (f64.eq (f64.sub (local.get $y) (local.get $y)) (f64.const 0))))
    (local.set $sco (select (local.get $co) (f64.const 0) (f64.eq (f64.sub (local.get $co) (local.get $co)) (f64.const 0))))
    (local.set $scg (select (local.get $cg) (f64.const 0) (f64.eq (f64.sub (local.get $cg) (local.get $cg)) (f64.const 0))))
    (local.set $cap (f64.mul (f64.const 8) (f64.const 0.9999)))
    (local.set $r (f64.min (f64.max (f64.sub (f64.add (local.get $sy) (local.get $sco)) (local.get $scg)) (f64.const 0)) (local.get $cap)))
    (local.set $g (f64.min (f64.max (f64.add (local.get $sy) (local.get $scg)) (f64.const 0)) (local.get $cap)))
    (local.set $b (f64.min (f64.max (f64.sub (f64.sub (local.get $sy) (local.get $sco)) (local.get $scg)) (f64.const 0)) (local.get $cap)))
    (local.set $k
      (f64.div
        (f64.const 1)
        (f64.max
          (f64.sub
            (f64.const 1)
            (f64.div (f64.max (f64.max (local.get $r) (local.get $g)) (local.get $b)) (f64.const 8))
          )
          (f64.div (f64.const 1) (f64.const 65536))
        )
      )
    )
    (f64.store (local.get $outPtr) (call $clampChan (f64.mul (f64.mul (local.get $r) (local.get $k)) (local.get $safeInv))))
    (f64.store offset=8 (local.get $outPtr) (call $clampChan (f64.mul (f64.mul (local.get $g) (local.get $k)) (local.get $safeInv))))
    (f64.store offset=16 (local.get $outPtr) (call $clampChan (f64.mul (f64.mul (local.get $b) (local.get $k)) (local.get $safeInv))))
  )

  ;; Helper: reprojects one point via matA (ptr 0) and matB (ptr 128), writing outX/outY to $outPtr.
  ;; Returns 1 if valid, 0 if behind previous camera or non-finite.
  (func $reprojectOne
    (param $uvX f64) (param $uvY f64) (param $depth f64) (param $jx f64) (param $jy f64) (param $outPtr i32)
    (result i32)
    (local $nx f64) (local $ny f64)
    (local $px f64) (local $py f64) (local $pz f64) (local $pw f64)
    (local $cx f64) (local $cy f64) (local $cw f64)
    (local $ox f64) (local $oy f64)

    (local.set $nx (f64.add (f64.sub (f64.mul (local.get $uvX) (f64.const 2)) (f64.const 1)) (local.get $jx)))
    (local.set $ny (f64.add (f64.sub (f64.const 1) (f64.mul (local.get $uvY) (f64.const 2))) (local.get $jy)))

    (local.set $px
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 0)) (local.get $nx)) (f64.mul (f64.load (i32.const 32)) (local.get $ny)))
          (f64.mul (f64.load (i32.const 64)) (local.get $depth))
        )
        (f64.load (i32.const 96))
      )
    )
    (local.set $py
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 8)) (local.get $nx)) (f64.mul (f64.load (i32.const 40)) (local.get $ny)))
          (f64.mul (f64.load (i32.const 72)) (local.get $depth))
        )
        (f64.load (i32.const 104))
      )
    )
    (local.set $pz
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 16)) (local.get $nx)) (f64.mul (f64.load (i32.const 48)) (local.get $ny)))
          (f64.mul (f64.load (i32.const 80)) (local.get $depth))
        )
        (f64.load (i32.const 112))
      )
    )
    (local.set $pw
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 24)) (local.get $nx)) (f64.mul (f64.load (i32.const 56)) (local.get $ny)))
          (f64.mul (f64.load (i32.const 88)) (local.get $depth))
        )
        (f64.load (i32.const 120))
      )
    )

    (local.set $cx
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 128)) (local.get $px)) (f64.mul (f64.load (i32.const 160)) (local.get $py)))
          (f64.mul (f64.load (i32.const 192)) (local.get $pz))
        )
        (f64.mul (f64.load (i32.const 224)) (local.get $pw))
      )
    )
    (local.set $cy
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 136)) (local.get $px)) (f64.mul (f64.load (i32.const 168)) (local.get $py)))
          (f64.mul (f64.load (i32.const 200)) (local.get $pz))
        )
        (f64.mul (f64.load (i32.const 232)) (local.get $pw))
      )
    )
    (local.set $cw
      (f64.add
        (f64.add
          (f64.add (f64.mul (f64.load (i32.const 152)) (local.get $px)) (f64.mul (f64.load (i32.const 184)) (local.get $py)))
          (f64.mul (f64.load (i32.const 216)) (local.get $pz))
        )
        (f64.mul (f64.load (i32.const 248)) (local.get $pw))
      )
    )

    (if (i32.eqz (i32.and (f64.eq (f64.sub (local.get $cw) (local.get $cw)) (f64.const 0)) (f64.gt (local.get $cw) (f64.const 0))))
      (then (return (i32.const 0)))
    )
    (local.set $ox (f64.add (f64.mul (f64.div (local.get $cx) (local.get $cw)) (f64.const 0.5)) (f64.const 0.5)))
    (local.set $oy (f64.sub (f64.const 0.5) (f64.mul (f64.div (local.get $cy) (local.get $cw)) (f64.const 0.5))))
    (if (i32.eqz (i32.and
          (f64.eq (f64.sub (local.get $ox) (local.get $ox)) (f64.const 0))
          (f64.eq (f64.sub (local.get $oy) (local.get $oy)) (f64.const 0))))
      (then (return (i32.const 0)))
    )
    (f64.store (local.get $outPtr) (local.get $ox))
    (f64.store offset=8 (local.get $outPtr) (local.get $oy))
    (i32.const 1)
  )

  ;; Helper: cubic convolution weights to $outPtr (4 x f64).
  (func $cubicWeightsTo (param $f f64) (param $c f64) (param $outPtr i32)
    (local $f2 f64) (local $f3 f64)
    (local.set $f2 (f64.mul (local.get $f) (local.get $f)))
    (local.set $f3 (f64.mul (local.get $f2) (local.get $f)))
    ;; w0 = -c*f3 + 2*c*f2 - c*f
    (f64.store
      (local.get $outPtr)
      (f64.sub
        (f64.add (f64.mul (f64.neg (local.get $c)) (local.get $f3)) (f64.mul (f64.mul (f64.const 2) (local.get $c)) (local.get $f2)))
        (f64.mul (local.get $c) (local.get $f))
      )
    )
    ;; w1 = (2 - c)*f3 - (3 - c)*f2 + 1
    (f64.store
      offset=8
      (local.get $outPtr)
      (f64.add
        (f64.sub
          (f64.mul (f64.sub (f64.const 2) (local.get $c)) (local.get $f3))
          (f64.mul (f64.sub (f64.const 3) (local.get $c)) (local.get $f2))
        )
        (f64.const 1)
      )
    )
    ;; w2 = -(2 - c)*f3 + (3 - 2*c)*f2 + c*f
    (f64.store
      offset=16
      (local.get $outPtr)
      (f64.add
        (f64.add
          (f64.mul (f64.neg (f64.sub (f64.const 2) (local.get $c))) (local.get $f3))
          (f64.mul (f64.sub (f64.const 3) (f64.mul (f64.const 2) (local.get $c))) (local.get $f2))
        )
        (f64.mul (local.get $c) (local.get $f))
      )
    )
    ;; w3 = c*f3 - c*f2
    (f64.store
      offset=24
      (local.get $outPtr)
      (f64.sub (f64.mul (local.get $c) (local.get $f3)) (f64.mul (local.get $c) (local.get $f2)))
    )
  )

  ;; Helper: IEEE-754 f64 exp(x) via Cody-Waite ln(2) range reduction + degree-13 polynomial.
  (func $expF64 (param $x f64) (result f64)
    (local $subScale f64)
    (local $xr f64)
    (local $kf f64)
    (local $r f64)
    (local $poly f64)
    (local $k i32)
    (local $scale f64)

    (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
    (if (f64.ge (local.get $x) (f64.const 709.782712893384)) (then (return (f64.const inf))))
    (if (f64.le (local.get $x) (f64.const -745.1332191019412)) (then (return (f64.const 0))))

    (local.set $subScale (f64.const 1))
    (local.set $xr (local.get $x))
    (if (f64.lt (local.get $xr) (f64.const -700))
      (then
        ;; Shift up by 512 * ln(2) so final exponent stays strictly normal, then scale by 2^-512.
        (local.set $xr (f64.add (local.get $xr) (f64.const 354.891356446692)))
        (local.set $subScale (f64.const 7.458340731200207e-155))
      )
    )

    (local.set $kf (f64.nearest (f64.mul (local.get $xr) (f64.const 1.4426950408889634))))
    (local.set $r
      (f64.sub
        (f64.sub (local.get $xr) (f64.mul (local.get $kf) (f64.const 0.6931471804855391)))
        (f64.mul (local.get $kf) (f64.const 7.440614790965583e-11))
      )
    )

    ;; Horner degree-13 for e^r on [-0.347, 0.347]
    (local.set $poly (f64.const 1.6059043836821613e-10))
    (local.set $poly (f64.add (f64.const 2.08767569878681e-9) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 2.505210838544172e-8) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 2.755731922398589e-7) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.0000027557319223985893) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.0000248015873015873) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.0001984126984126984) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.001388888888888889) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.041666666666666664) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.16666666666666666) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 0.5) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 1) (f64.mul (local.get $poly) (local.get $r))))
    (local.set $poly (f64.add (f64.const 1) (f64.mul (local.get $poly) (local.get $r))))

    (local.set $k (i32.trunc_f64_s (local.get $kf)))
    (local.set $scale
      (f64.reinterpret_i64
        (i64.shl (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1023))) (i64.const 52))
      )
    )
    (f64.mul (f64.mul (local.get $poly) (local.get $scale)) (local.get $subScale))
  )

  ;; ==================== Exported Scalar & Batch Entry Points ====================

  (func (export "reprojectFromDepth")
    (param $uvX f64) (param $uvY f64) (param $depth f64) (param $jx f64) (param $jy f64)
    (result i32)
    (call $reprojectOne (local.get $uvX) (local.get $uvY) (local.get $depth) (local.get $jx) (local.get $jy) (i32.const 768))
  )

  (func (export "reprojectFromDepthBatch")
    (param $count i32) (param $jx f64) (param $jy f64) (param $inPtr i32) (param $outPtr i32)
    (result i32)
    (local $i i32)
    (local $ip i32)
    (local $op i32)
    (local $ok i32)
    (local $validCount i32)
    (local.set $i (i32.const 0))
    (local.set $validCount (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $ip (i32.add (local.get $inPtr) (i32.mul (local.get $i) (i32.const 24))))
          (local.set $op (i32.add (local.get $outPtr) (i32.mul (local.get $i) (i32.const 24))))
          (local.set $ok
            (call $reprojectOne
              (f64.load (local.get $ip))
              (f64.load offset=8 (local.get $ip))
              (f64.load offset=16 (local.get $ip))
              (local.get $jx)
              (local.get $jy)
              (local.get $op)
            )
          )
          (f64.store offset=16 (local.get $op) (f64.convert_i32_s (local.get $ok)))
          (local.set $validCount (i32.add (local.get $validCount) (local.get $ok)))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
    (local.get $validCount)
  )

  (func (export "toWork") (param $r f64) (param $g f64) (param $b f64) (param $expNow f64)
    (call $toWorkTo (local.get $r) (local.get $g) (local.get $b) (local.get $expNow) (i32.const 768))
  )

  (func (export "toWorkBatch") (param $count i32) (param $expNow f64) (param $inPtr i32) (param $outPtr i32)
    (local $i i32)
    (local $ip i32)
    (local $op i32)
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $ip (i32.add (local.get $inPtr) (i32.mul (local.get $i) (i32.const 24))))
          (local.set $op (i32.add (local.get $outPtr) (i32.mul (local.get $i) (i32.const 24))))
          (call $toWorkTo
            (f64.load (local.get $ip))
            (f64.load offset=8 (local.get $ip))
            (f64.load offset=16 (local.get $ip))
            (local.get $expNow)
            (local.get $op)
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  (func (export "fromWork") (param $y f64) (param $co f64) (param $cg f64) (param $invExp f64)
    (call $fromWorkTo (local.get $y) (local.get $co) (local.get $cg) (local.get $invExp) (i32.const 768))
  )

  (func (export "fromWorkBatch") (param $count i32) (param $invExp f64) (param $inPtr i32) (param $outPtr i32)
    (local $i i32)
    (local $ip i32)
    (local $op i32)
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $ip (i32.add (local.get $inPtr) (i32.mul (local.get $i) (i32.const 24))))
          (local.set $op (i32.add (local.get $outPtr) (i32.mul (local.get $i) (i32.const 24))))
          (call $fromWorkTo
            (f64.load (local.get $ip))
            (f64.load offset=8 (local.get $ip))
            (f64.load offset=16 (local.get $ip))
            (local.get $invExp)
            (local.get $op)
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  (func (export "cubicWeights") (param $f f64) (param $c f64)
    (call $cubicWeightsTo (local.get $f) (local.get $c) (i32.const 768))
  )

  (func (export "cubicWeightsBatch") (param $count i32) (param $c f64) (param $fPtr i32) (param $outPtr i32)
    (local $i i32)
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (call $cubicWeightsTo
            (f64.load (i32.add (local.get $fPtr) (i32.mul (local.get $i) (i32.const 8))))
            (local.get $c)
            (i32.add (local.get $outPtr) (i32.mul (local.get $i) (i32.const 32)))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  (func (export "sampleWeight") (param $dist f64) (param $falloff f64) (result f64)
    (if (i32.eqz (f64.eq (f64.sub (local.get $dist) (local.get $dist)) (f64.const 0)))
      (then (return (f64.const 0)))
    )
    (if (i32.eqz (i32.and (f64.eq (f64.sub (local.get $falloff) (local.get $falloff)) (f64.const 0)) (f64.gt (local.get $falloff) (f64.const 0))))
      (then (return (f64.const 1)))
    )
    (call $expF64 (f64.mul (f64.mul (f64.neg (local.get $falloff)) (local.get $dist)) (local.get $dist)))
  )

  (func (export "sampleWeightBatch") (param $count i32) (param $falloff f64) (param $distPtr i32) (param $outPtr i32)
    (local $i i32)
    (local $d f64)
    (local $w f64)
    (local $validFalloff i32)
    (local.set $validFalloff
      (i32.and (f64.eq (f64.sub (local.get $falloff) (local.get $falloff)) (f64.const 0)) (f64.gt (local.get $falloff) (f64.const 0)))
    )
    (local.set $i (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $d (f64.load (i32.add (local.get $distPtr) (i32.mul (local.get $i) (i32.const 8)))))
          (local.set $w
            (if (result f64) (f64.eq (f64.sub (local.get $d) (local.get $d)) (f64.const 0))
              (then
                (if (result f64) (local.get $validFalloff)
                  (then (call $expF64 (f64.mul (f64.mul (f64.neg (local.get $falloff)) (local.get $d)) (local.get $d))))
                  (else (f64.const 1))
                )
              )
              (else (f64.const 0))
            )
          )
          (f64.store (i32.add (local.get $outPtr) (i32.mul (local.get $i) (i32.const 8))) (local.get $w))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  (func (export "accumulate") (param $w f64) (param $s f64) (param $wMax f64) (result f64)
    (local $sw f64) (local $ss f64) (local $sMax f64)
    (local.set $sw (select (local.get $w) (f64.const 0) (i32.and (f64.eq (f64.sub (local.get $w) (local.get $w)) (f64.const 0)) (f64.gt (local.get $w) (f64.const 0)))))
    (local.set $ss (select (local.get $s) (f64.const 0) (i32.and (f64.eq (f64.sub (local.get $s) (local.get $s)) (f64.const 0)) (f64.gt (local.get $s) (f64.const 0)))))
    (local.set $sMax (select (local.get $wMax) (f64.const 0) (i32.and (f64.eq (f64.sub (local.get $wMax) (local.get $wMax)) (f64.const 0)) (f64.gt (local.get $wMax) (f64.const 0)))))
    (f64.store (i32.const 768) (f64.min (f64.add (local.get $sw) (local.get $ss)) (local.get $sMax)))
    (f64.div (local.get $ss) (f64.max (f64.add (local.get $sw) (local.get $ss)) (f64.const 1e-6)))
  )

  ;; Halton radical inverse for base >= 2 and finite index > 0.
  (func (export "halton") (param $index f64) (param $base i32) (result f64)
    (local $f f64) (local $r f64) (local $i f64) (local $b f64) (local $rem f64) (local $q f64)
    (if (i32.eqz (i32.and (f64.eq (f64.sub (local.get $index) (local.get $index)) (f64.const 0)) (f64.gt (local.get $index) (f64.const 0))))
      (then (return (f64.const 0)))
    )
    (local.set $f (f64.const 1))
    (local.set $r (f64.const 0))
    (local.set $i (f64.floor (local.get $index)))
    (local.set $b (f64.convert_i32_s (local.get $base)))
    (loop $L
      (if (f64.gt (local.get $i) (f64.const 0))
        (then
          (local.set $f (f64.div (local.get $f) (local.get $b)))
          (local.set $q (f64.floor (f64.div (local.get $i) (local.get $b))))
          (local.set $rem (f64.sub (local.get $i) (f64.mul (local.get $q) (local.get $b))))
          (local.set $r (f64.add (local.get $r) (f64.mul (local.get $f) (local.get $rem))))
          (local.set $i (local.get $q))
          (br $L)
        )
      )
    )
    (local.get $r)
  )

  (func (export "applyJitter") (param $jx f64) (param $jy f64) (param $inPtr i32) (param $outPtr i32)
    (local $c i32) (local $ip i32) (local $op i32)
    (local $w f64) (local $sx f64) (local $sy f64)
    (local.set $sx (select (local.get $jx) (f64.const 0) (f64.eq (f64.sub (local.get $jx) (local.get $jx)) (f64.const 0))))
    (local.set $sy (select (local.get $jy) (f64.const 0) (f64.eq (f64.sub (local.get $jy) (local.get $jy)) (f64.const 0))))
    (local.set $c (i32.const 0))
    (loop $L
      (if (i32.lt_s (local.get $c) (i32.const 4))
        (then
          (local.set $ip (i32.add (local.get $inPtr) (i32.mul (local.get $c) (i32.const 32))))
          (local.set $op (i32.add (local.get $outPtr) (i32.mul (local.get $c) (i32.const 32))))
          (local.set $w (f64.load offset=24 (local.get $ip)))
          (f64.store (local.get $op) (f64.add (f64.load (local.get $ip)) (f64.mul (local.get $sx) (local.get $w))))
          (f64.store offset=8 (local.get $op) (f64.add (f64.load offset=8 (local.get $ip)) (f64.mul (local.get $sy) (local.get $w))))
          (f64.store offset=16 (local.get $op) (f64.load offset=16 (local.get $ip)))
          (f64.store offset=24 (local.get $op) (local.get $w))
          (local.set $c (i32.add (local.get $c) (i32.const 1)))
          (br $L)
        )
      )
    )
  )

  ;; DynamicResolution sample insertion sort (256 -> 512) + percentile hysteresis evaluation.
  ;; Writes lastStatMs to out[0] (offset 768) and returns target scale index.
  (func (export "dynresEvalStep")
    (param $count i32) (param $index i32) (param $top i32)
    (param $minScale f64) (param $maxScale f64) (param $step f64)
    (param $budgetMs f64) (param $downAt f64) (param $upAt f64) (param $missedMs f64)
    (param $gpuSeen i32)
    (result i32)
    (local $i i32) (local $j i32) (local $v f64) (local $sj f64)
    (local $pIdx i32) (local $typical f64) (local $high f64)
    (local $s f64) (local $up f64) (local $predicted f64)

    ;; Insertion sort up to 32 samples from 256 into 512
    (local.set $i (i32.const 0))
    (loop $Outer
      (if (i32.lt_s (local.get $i) (local.get $count))
        (then
          (local.set $v (f64.load (i32.add (i32.const 256) (i32.mul (local.get $i) (i32.const 8)))))
          (local.set $j (i32.sub (local.get $i) (i32.const 1)))
          (block $BreakInner
            (loop $Inner
              (if (i32.lt_s (local.get $j) (i32.const 0)) (then (br $BreakInner)))
              (local.set $sj (f64.load (i32.add (i32.const 512) (i32.mul (local.get $j) (i32.const 8)))))
              (if (f64.le (local.get $sj) (local.get $v)) (then (br $BreakInner)))
              (f64.store (i32.add (i32.const 512) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 8))) (local.get $sj))
              (local.set $j (i32.sub (local.get $j) (i32.const 1)))
              (br $Inner)
            )
          )
          (f64.store (i32.add (i32.const 512) (i32.mul (i32.add (local.get $j) (i32.const 1)) (i32.const 8))) (local.get $v))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $Outer)
        )
      )
    )

    ;; Percentiles: 0.40 (down) and 0.75 (up)
    (local.set $pIdx (i32.trunc_f64_s (f64.floor (f64.mul (f64.const 0.4) (f64.convert_i32_s (local.get $count))))))
    (if (i32.ge_s (local.get $pIdx) (local.get $count)) (then (local.set $pIdx (i32.sub (local.get $count) (i32.const 1)))))
    (local.set $typical (f64.load (i32.add (i32.const 512) (i32.mul (local.get $pIdx) (i32.const 8)))))

    (local.set $pIdx (i32.trunc_f64_s (f64.floor (f64.mul (f64.const 0.75) (f64.convert_i32_s (local.get $count))))))
    (if (i32.ge_s (local.get $pIdx) (local.get $count)) (then (local.set $pIdx (i32.sub (local.get $count) (i32.const 1)))))
    (local.set $high (f64.load (i32.add (i32.const 512) (i32.mul (local.get $pIdx) (i32.const 8)))))
    (f64.store (i32.const 768) (local.get $high))

    (if (local.get $gpuSeen)
      (then
        (if (i32.eqz (i32.and (f64.eq (f64.sub (local.get $budgetMs) (local.get $budgetMs)) (f64.const 0)) (f64.gt (local.get $budgetMs) (f64.const 0))))
          (then (return (local.get $index)))
        )
        (if (f64.gt (local.get $typical) (f64.mul (local.get $budgetMs) (local.get $downAt)))
          (then (return (select (i32.sub (local.get $index) (i32.const 1)) (local.get $index) (i32.gt_s (local.get $index) (i32.const 0)))))
        )
        (if (i32.lt_s (local.get $index) (local.get $top))
          (then
            (local.set $s (f64.min (local.get $maxScale) (f64.add (local.get $minScale) (f64.mul (f64.convert_i32_s (local.get $index)) (local.get $step)))))
            (local.set $up (f64.min (local.get $maxScale) (f64.add (local.get $minScale) (f64.mul (f64.convert_i32_s (i32.add (local.get $index) (i32.const 1))) (local.get $step)))))
            (local.set $predicted (f64.mul (local.get $high) (f64.div (f64.mul (local.get $up) (local.get $up)) (f64.mul (local.get $s) (local.get $s)))))
            (if (f64.lt (local.get $predicted) (f64.mul (local.get $budgetMs) (local.get $upAt)))
              (then (return (i32.add (local.get $index) (i32.const 1))))
            )
          )
        )
      )
      (else
        (if (f64.gt (local.get $typical) (local.get $missedMs))
          (then (return (select (i32.sub (local.get $index) (i32.const 1)) (local.get $index) (i32.gt_s (local.get $index) (i32.const 0)))))
        )
      )
    )
    (local.get $index)
  )
)
